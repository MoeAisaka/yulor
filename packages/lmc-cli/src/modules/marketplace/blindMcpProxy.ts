import { randomBytes, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { buildServerRelayMcpUrl, connectPinnedTlsSocket, normalizeTlsPinSha256 } from './tlsPin';
import {
    createPinnedLookup,
    isAllowedPersonalMcpIp,
    resolveAndPinHost,
    resolvePublicHostViaDoh,
    sanitizeAllowedPrivateIps,
    type HostLookup,
} from '@/modules/security/networkSsrfGuard';
import { collectHostLocalIps } from '@/daemon/sharedUserEnv';
import {
    fetchMarketplaceRuntimeBundle,
    type MarketplaceRuntimeBundle,
    type RuntimeMcpServerSpec,
} from './marketplaceRuntime';
import {
    chooseLowerMcpProtocolVersion,
    handlePossibleProtocol400,
    readOptionalBufferedBody,
    rewriteMcpInitializeProtocolVersion,
    shouldClampMcpProtocolVersion,
} from './mcpProtocolCompat';

export const IDENTITY_TOKEN_REFRESH_LEAD_SECONDS = 300;
export const MAX_REFRESHABLE_MCP_BODY_BYTES = 16 * 1024 * 1024;
const DEFAULT_MIN_FORCE_REFRESH_INTERVAL_MS = 3_000;
const DEFAULT_PROACTIVE_FAILURE_BACKOFF_MS = 15_000;

const YULOR_IDENTITY_TOKEN_RE = /\byulor_id_v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\b/;

const OWNER_PROXY_STRIPPED_HEADERS: ReadonlySet<string> = new Set([
    'host',
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    'content-length',
    'authorization',
    'x-yulor-identity',
    'origin',
]);

const OWNER_PROXY_FORWARDED_HEADERS: ReadonlySet<string> = new Set([
    'accept',
    'content-type',
    'mcp-session-id',
    'mcp-protocol-version',
    'last-event-id',
    'app',
]);

const OWNER_PROXY_RESPONSE_HEADERS = [
    'content-type',
    'mcp-session-id',
    'cache-control',
    'x-accel-buffering',
] as const;

const SAFE_HTTP_HEADER_VALUE_RE = /^[\t\x20-\x7E]*$/;

function findInvalidHeaderName(headers: Record<string, string>): string | null {
    for (const [k, v] of Object.entries(headers)) {
        try {
            http.validateHeaderName(k);
            http.validateHeaderValue(k, v);
            if (!SAFE_HTTP_HEADER_VALUE_RE.test(v)) return k;
        } catch {
            return k;
        }
    }
    return null;
}

function parseHttpUrl(raw: string | undefined): URL | null {
    if (!raw?.trim()) return null;
    try {
        const parsed = new URL(raw.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        return parsed;
    } catch {
        return null;
    }
}

/**
 * Extracts the Unix expiry timestamp (seconds) for an identity-bearing MCP header map.
 * Prefers the authoritative server-emitted `explicitExpiresAt`, falling back to decoding
 * the `exp` claim of any embedded `yulor_id_v1.<b64url>.<sig>` assertion.
 */
export function extractIdentityTokenExpirySeconds(
    headers: Readonly<Record<string, string>> | undefined,
    explicitExpiresAt?: number | null,
): number | null {
    if (typeof explicitExpiresAt === 'number' && Number.isFinite(explicitExpiresAt) && explicitExpiresAt > 0) {
        return Math.floor(explicitExpiresAt);
    }
    if (!headers) return null;
    let earliest: number | null = null;
    for (const val of Object.values(headers)) {
        if (typeof val !== 'string') continue;
        const m = YULOR_IDENTITY_TOKEN_RE.exec(val);
        if (!m?.[1]) continue;
        try {
            const parsed = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')) as { exp?: unknown };
            if (typeof parsed?.exp === 'number' && Number.isFinite(parsed.exp) && parsed.exp > 0) {
                const expSec = Math.floor(parsed.exp);
                if (earliest === null || expSec < earliest) {
                    earliest = expSec;
                }
            }
        } catch {
            // Ignore malformed token payload
        }
    }
    return earliest;
}

export function headersContainIdentityToken(headers: Readonly<Record<string, string>> | undefined): boolean {
    if (!headers) return false;
    for (const val of Object.values(headers)) {
        if (typeof val === 'string' && YULOR_IDENTITY_TOKEN_RE.test(val)) return true;
    }
    return false;
}

export interface RefreshableUpstreamTarget {
    serverName: string;
    url: URL;
    lockedHeaders: Record<string, string>;
    strippedHeaderNames: Set<string>;
    adminManaged: boolean;
    managedByMarketplace: boolean;
    /** When true, requests forward to Yulor Server `/v1/lmc/marketplace/mcp-relay/:itemId` using the caller's live auth token. */
    serverRelay?: boolean;
    serverRelayItemId?: string;
    /** Optional normalized 64-hex leaf certificate SHA-256 fingerprint for direct pinned HTTPS MCP endpoints. */
    tlsPinSha256?: string | null;
    /** Canonical RFC1918 IPv4s of the member's own SSH-verified bound PCs (non-admin personal MCPs only). */
    allowedPrivateIps?: ReadonlySet<string>;
    oauthAuth?: boolean;
    identityTokenExpiresAt: number | null;
    refreshable: boolean;
    revoked: boolean;
    /** Learned upstream-compatible `MCP-Protocol-Version` after an upstream 400 Unsupported protocol version response. */
    clampedProtocolVersion?: string;
}

/**
 * Applies a freshly fetched Marketplace runtime bundle to a map of in-memory upstream targets.
 * - Updates `lockedHeaders`, `allowedPrivateIps`, and `identityTokenExpiresAt` in-place when origin and header validity hold.
 * - Immediately revokes (`revoked = true`, clears `lockedHeaders` and `allowedPrivateIps`) any previously mounted Marketplace
 *   target that disappeared from the authoritative bundle (e.g. offboarded account or admin disable).
 */
export function applyRefreshedBundleToTargets(
    targets: ReadonlyMap<string, RefreshableUpstreamTarget>,
    bundle: MarketplaceRuntimeBundle,
    alwaysStrippedHeaders: ReadonlySet<string>,
    getBlockedPrivateTargets?: () => Iterable<string>,
    relayServerUrl?: string,
): void {
    const byName = new Map<string, RuntimeMcpServerSpec>();
    for (const srv of bundle.mcpServers ?? []) {
        if (srv?.serverName && (srv.transport === 'http' || srv.transport === 'sse') && srv.url) {
            byName.set(srv.serverName, srv);
        }
    }
    const blockedPrivateTargets = getBlockedPrivateTargets ? [...getBlockedPrivateTargets()] : undefined;

    for (const [serverName, target] of targets.entries()) {
        if (!target.managedByMarketplace) continue;
        const fresh = byName.get(serverName);
        if (!fresh) {
            target.lockedHeaders = {};
            target.allowedPrivateIps = undefined;
            target.identityTokenExpiresAt = null;
            target.revoked = true;
            continue;
        }
        if (target.serverRelay) {
            if (fresh.serverRelay !== true || fresh.itemId !== target.serverRelayItemId) {
                target.lockedHeaders = {};
                target.allowedPrivateIps = undefined;
                target.identityTokenExpiresAt = null;
                target.revoked = true;
                continue;
            }
            target.adminManaged = true;
            target.revoked = false;
            continue;
        }
        if (fresh.serverRelay === true && fresh.itemId && target.adminManaged) {
            const relayUrl = buildServerRelayMcpUrl(relayServerUrl ?? configuration.serverUrl ?? '', fresh.itemId);
            if (relayUrl) {
                target.serverRelay = true;
                target.serverRelayItemId = fresh.itemId;
                target.url = relayUrl;
                target.lockedHeaders = {};
                target.tlsPinSha256 = null;
                target.allowedPrivateIps = undefined;
                target.oauthAuth = false;
                target.identityTokenExpiresAt = null;
                target.refreshable = false;
                target.strippedHeaderNames = new Set(alwaysStrippedHeaders);
                target.adminManaged = true;
                target.revoked = false;
                continue;
            }
        }
        const parsedFreshUrl = parseHttpUrl(fresh.url);
        if (!parsedFreshUrl || parsedFreshUrl.origin !== target.url.origin) {
            // Refuse silent cross-origin credential retargeting mid-session; revoke until clean reload.
            target.lockedHeaders = {};
            target.allowedPrivateIps = undefined;
            target.identityTokenExpiresAt = null;
            target.revoked = true;
            continue;
        }
        const nextHeaders: Record<string, string> = { ...(fresh.headers ?? {}) };
        if (findInvalidHeaderName(nextHeaders)) {
            continue;
        }
        const nextAdminManaged = fresh.adminManaged === true;
        const nextRawTlsPin = nextAdminManaged ? (fresh.tlsPinSha256 ?? '').trim() : '';
        const nextTlsPin = nextRawTlsPin ? normalizeTlsPinSha256(nextRawTlsPin) : null;
        if (nextRawTlsPin && (!nextTlsPin || parsedFreshUrl.protocol !== 'https:')) {
            target.lockedHeaders = {};
            target.allowedPrivateIps = undefined;
            target.identityTokenExpiresAt = null;
            target.revoked = true;
            continue;
        }
        target.url = parsedFreshUrl;
        target.lockedHeaders = nextHeaders;
        target.adminManaged = nextAdminManaged;
        target.tlsPinSha256 = nextTlsPin;
        target.allowedPrivateIps = target.adminManaged
            ? undefined
            : sanitizeAllowedPrivateIps(fresh.allowedPrivateIps, blockedPrivateTargets);
        target.oauthAuth = fresh.oauthAuth === true;
        target.identityTokenExpiresAt = extractIdentityTokenExpirySeconds(nextHeaders, fresh.identityTokenExpiresAt);
        target.refreshable = target.refreshable || target.oauthAuth || target.identityTokenExpiresAt !== null || headersContainIdentityToken(nextHeaders);
        target.revoked = false;
        const nextStripped = new Set(alwaysStrippedHeaders);
        for (const key of Object.keys(nextHeaders)) {
            nextStripped.add(key.toLowerCase());
        }
        target.strippedHeaderNames = nextStripped;
    }
}

export interface MarketplaceIdentityRefresher {
    /** Refreshes headers proactively when near expiry (< leadSeconds) or reactively when `force` is true (e.g. HTTP 401). */
    ensureFresh: (opts?: { force?: boolean; currentExpiresAt?: number | null; forceRefreshOAuthServer?: string }) => Promise<{ refreshed: boolean; attempted: boolean }>;
    /** Directly applies an externally fetched runtime bundle (e.g. from turn freshness tracker). */
    applyBundle: (bundle: MarketplaceRuntimeBundle) => void;
}

export function createMarketplaceIdentityRefresher(opts: {
    getAuthToken?: () => string | null | undefined;
    fetchBundle?: (authToken: string, fetchOpts?: { forceRefreshOAuth?: string }) => Promise<MarketplaceRuntimeBundle | null>;
    onBundleRefreshed: (bundle: MarketplaceRuntimeBundle) => void;
    leadSeconds?: number;
    minForceIntervalMs?: number;
    failureBackoffMs?: number;
    nowMs?: () => number;
}): MarketplaceIdentityRefresher {
    const leadSeconds = opts.leadSeconds ?? IDENTITY_TOKEN_REFRESH_LEAD_SECONDS;
    const minForceIntervalMs = opts.minForceIntervalMs ?? DEFAULT_MIN_FORCE_REFRESH_INTERVAL_MS;
    const failureBackoffMs = opts.failureBackoffMs ?? DEFAULT_PROACTIVE_FAILURE_BACKOFF_MS;
    const nowMs = opts.nowMs ?? (() => Date.now());
    const fetcher = opts.fetchBundle ?? ((token: string, fetchOpts?: { forceRefreshOAuth?: string }) =>
        fetchMarketplaceRuntimeBundle(token, { timeoutMs: 5000, maxAttempts: 2, ...(fetchOpts?.forceRefreshOAuth ? { forceRefreshOAuth: fetchOpts.forceRefreshOAuth } : {}) }));

    let inFlight: Promise<boolean> | null = null;
    let lastSuccessMs = 0;
    let lastFailureMs = 0;

    const runSingleFlightRefresh = (forceRefreshOAuth?: string): Promise<boolean> => {
        if (inFlight) return inFlight;
        inFlight = (async () => {
            const token = opts.getAuthToken?.()?.trim();
            if (!token) {
                lastFailureMs = nowMs();
                return false;
            }
            try {
                const bundle = await fetcher(token, forceRefreshOAuth ? { forceRefreshOAuth } : undefined);
                if (!bundle) {
                    lastFailureMs = nowMs();
                    return false;
                }
                opts.onBundleRefreshed(bundle);
                lastSuccessMs = nowMs();
                lastFailureMs = 0;
                return true;
            } catch (error) {
                lastFailureMs = nowMs();
                logger.debug('[blindMcpProxy] Silent identity token refresh failed:', error);
                return false;
            } finally {
                inFlight = null;
            }
        })();
        return inFlight;
    };

    return {
        async ensureFresh(refreshOpts) {
            const force = refreshOpts?.force === true;
            const currentNowMs = nowMs();
            const nowSec = Math.floor(currentNowMs / 1000);
            if (!force) {
                const exp = refreshOpts?.currentExpiresAt;
                if (typeof exp !== 'number' || !Number.isFinite(exp) || exp - nowSec >= leadSeconds) {
                    return { refreshed: false, attempted: false };
                }
                // Back off repeated proactive retries while the token is still unexpired so an unreachable
                // Center does not add a multi-second timeout to every MCP call; retry immediately once expired.
                if (
                    !inFlight
                    && exp > nowSec
                    && lastFailureMs > 0
                    && currentNowMs - lastFailureMs < failureBackoffMs
                ) {
                    return { refreshed: false, attempted: false };
                }
            } else if (!inFlight && lastSuccessMs > 0 && currentNowMs - lastSuccessMs < minForceIntervalMs) {
                // Another concurrent request just refreshed moments ago; reuse the updated in-memory headers.
                return { refreshed: true, attempted: false };
            }
            const ok = await runSingleFlightRefresh(force ? refreshOpts?.forceRefreshOAuthServer : undefined);
            return { refreshed: ok, attempted: true };
        },
        applyBundle(bundle) {
            opts.onBundleRefreshed(bundle);
            lastSuccessMs = nowMs();
            lastFailureMs = 0;
        },
    };
}

function safeBearerMatch(req: IncomingMessage, expectedToken: string): boolean {
    const auth = req.headers.authorization;
    if (typeof auth !== 'string') return false;
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (!m) return false;
    const provided = Buffer.from(m[1].trim(), 'utf8');
    const expected = Buffer.from(expectedToken, 'utf8');
    if (provided.length !== expected.length) return false;
    return timingSafeEqual(provided, expected);
}

function sendJson(res: ServerResponse, status: number, payload: Record<string, unknown>): void {
    if (res.headersSent) return;
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
    });
    res.end(body);
}

async function readBodyLimited(req: IncomingMessage, limitBytes: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > limitBytes) {
            throw Object.assign(new Error('Request payload too large'), { statusCode: 413 });
        }
        chunks.push(buf);
    }
    return Buffer.concat(chunks);
}

export interface OwnerMarketplaceBlindProxy {
    /** Full server list with blind-proxied HTTP/SSE entries rewritten to localhost ephemeral bearer endpoints. */
    rewrittenServers: RuntimeMcpServerSpec[];
    /** Names of servers actively routed through this loopback proxy. */
    proxiedServerNames: string[];
    /** Updates in-memory upstream headers from a freshly fetched bundle without touching disk. */
    updateBundle: (bundle: MarketplaceRuntimeBundle) => void;
    stop: () => Promise<void>;
}

/**
 * Starts a lightweight per-session localhost blind HTTP proxy for personal-PC Owner sessions
 * (`Claude`, `Codex`, `Antigravity`). Routes `blindProxy: true` HTTP/SSE Marketplace servers
 * through `127.0.0.1:<ephemeralPort>` so short-TTL `X-Yulor-Identity` assertions and managed
 * secrets stay strictly in memory, never touch disk (e.g. `~/.gemini/config/mcp_config.json`),
 * and silently refresh before expiry (< 300s) or on upstream HTTP 401.
 *
 * Returns `null` (zero sockets opened) when no HTTP/SSE server requires blind proxying.
 */
export async function startOwnerMarketplaceBlindProxy(opts: {
    servers: readonly RuntimeMcpServerSpec[] | undefined;
    engine?: 'claude' | 'codex' | 'agy';
    serverUrl?: string;
    getAuthToken?: () => string | null | undefined;
    fetchBundle?: (authToken: string, fetchOpts?: { forceRefreshOAuth?: string }) => Promise<MarketplaceRuntimeBundle | null>;
    upstreamHostLookup?: HostLookup;
    leadSeconds?: number;
    minForceIntervalMs?: number;
    nowMs?: () => number;
}): Promise<OwnerMarketplaceBlindProxy | null> {
    const inputServers = Array.isArray(opts.servers) ? opts.servers : [];
    const targets = new Map<string, RefreshableUpstreamTarget>();
    const relayServerUrl = (opts.serverUrl ?? configuration.serverUrl ?? '').trim();

    for (const srv of inputServers) {
        if (!srv?.serverName || srv.serverName === 'lmc' || srv.serverName === 'yulor-browser' || srv.serverName === 'yulor-desktop') {
            continue;
        }
        if ((srv.transport !== 'http' && srv.transport !== 'sse') || !srv.url) continue;
        if (srv.blindProxy !== true && srv.serverRelay !== true) continue;
        if (targets.has(srv.serverName)) continue;

        if (srv.serverRelay === true && srv.itemId) {
            const relayUrl = buildServerRelayMcpUrl(relayServerUrl, srv.itemId);
            if (!relayUrl) continue;
            targets.set(srv.serverName, {
                serverName: srv.serverName,
                url: relayUrl,
                lockedHeaders: {},
                strippedHeaderNames: new Set(OWNER_PROXY_STRIPPED_HEADERS),
                adminManaged: true,
                managedByMarketplace: true,
                serverRelay: true,
                serverRelayItemId: srv.itemId,
                tlsPinSha256: null,
                identityTokenExpiresAt: null,
                refreshable: false,
                revoked: false,
            });
            continue;
        }

        const parsedUrl = parseHttpUrl(srv.url);
        if (!parsedUrl) continue;
        const lockedHeaders: Record<string, string> = { ...(srv.headers ?? {}) };
        const badHeader = findInvalidHeaderName(lockedHeaders);
        if (badHeader) {
            logger.debug(`[blindMcpProxy] Skipping Owner blind MCP ${srv.serverName} due to invalid header: ${badHeader}`);
            continue;
        }
        const strippedHeaderNames = new Set(OWNER_PROXY_STRIPPED_HEADERS);
        for (const k of Object.keys(lockedHeaders)) {
            strippedHeaderNames.add(k.toLowerCase());
        }
        const identityTokenExpiresAt = extractIdentityTokenExpirySeconds(lockedHeaders, srv.identityTokenExpiresAt);
        const oauthAuth = srv.oauthAuth === true;
        const refreshable = oauthAuth || identityTokenExpiresAt !== null || headersContainIdentityToken(lockedHeaders);
        const adminManaged = srv.adminManaged === true;
        const rawTlsPin = adminManaged ? (srv.tlsPinSha256 ?? '').trim() : '';
        const tlsPinSha256 = rawTlsPin ? normalizeTlsPinSha256(rawTlsPin) : null;
        if (rawTlsPin && (!tlsPinSha256 || parsedUrl.protocol !== 'https:')) {
            logger.debug(`[blindMcpProxy] Skipping Owner blind MCP ${srv.serverName}: TLS pin requires https:// and valid 64-hex SHA-256`);
            continue;
        }
        targets.set(srv.serverName, {
            serverName: srv.serverName,
            url: parsedUrl,
            lockedHeaders,
            strippedHeaderNames,
            adminManaged,
            managedByMarketplace: true,
            tlsPinSha256,
            allowedPrivateIps: adminManaged ? undefined : sanitizeAllowedPrivateIps(srv.allowedPrivateIps, collectHostLocalIps()),
            oauthAuth,
            identityTokenExpiresAt,
            refreshable,
            revoked: false,
        });
    }

    if (targets.size === 0) return null;

    const nowMs = opts.nowMs ?? (() => Date.now());
    const refresher = createMarketplaceIdentityRefresher({
        getAuthToken: opts.getAuthToken,
        fetchBundle: opts.fetchBundle,
        leadSeconds: opts.leadSeconds,
        minForceIntervalMs: opts.minForceIntervalMs,
        nowMs,
        onBundleRefreshed: (bundle) => applyRefreshedBundleToTargets(
            targets,
            bundle,
            OWNER_PROXY_STRIPPED_HEADERS,
            () => collectHostLocalIps(),
            relayServerUrl,
        ),
    });

    const engineAppHeader =
        opts.engine === 'agy' ? 'Antigravity' : opts.engine === 'codex' ? 'Codex' : 'Claude Code';
    const token = randomBytes(32).toString('hex');

    const buildUpstreamHeaders = (req: IncomingMessage, target: RefreshableUpstreamTarget, bodyLen?: number): Record<string, string> => {
        const out: Record<string, string> = {};
        for (const [rawKey, rawVal] of Object.entries(req.headers)) {
            const lower = rawKey.toLowerCase();
            if (target.strippedHeaderNames.has(lower)) continue;
            if (!OWNER_PROXY_FORWARDED_HEADERS.has(lower)) continue;
            const val = Array.isArray(rawVal) ? rawVal.join(', ') : rawVal;
            if (typeof val === 'string' && val.length > 0) {
                out[lower] = val;
            }
        }
        if (target.clampedProtocolVersion && shouldClampMcpProtocolVersion(out['mcp-protocol-version'], target.clampedProtocolVersion)) {
            out['mcp-protocol-version'] = target.clampedProtocolVersion;
        }
        for (const [k, v] of Object.entries(target.lockedHeaders)) {
            out[k] = v;
        }
        const hasApp = Object.keys(out).some((k) => k.toLowerCase() === 'app');
        if (!hasApp) out.APP = engineAppHeader;
        if (typeof bodyLen === 'number' && bodyLen > 0) {
            out['content-length'] = String(bodyLen);
        }
        return out;
    };

    const resolvePin = async (target: RefreshableUpstreamTarget): Promise<{ ok: true; pin: { address: string; family: 4 | 6 } | null } | { ok: false; detail: string }> => {
        if (target.adminManaged) return { ok: true, pin: null };
        const resolved = await resolveAndPinHost(target.url.hostname, {
            isAllowed: (addr) => isAllowedPersonalMcpIp(addr, target.allowedPrivateIps),
            lookup: opts.upstreamHostLookup,
            fakeIpFallbackLookup: opts.upstreamHostLookup ? undefined : resolvePublicHostViaDoh,
        });
        if (!resolved.ok) return { ok: false, detail: resolved.detail };
        return { ok: true, pin: { address: resolved.address, family: resolved.family } };
    };

    const forwardOnce = async (
        req: IncomingMessage,
        res: ServerResponse,
        target: RefreshableUpstreamTarget,
        method: string,
        bufferedBody: Buffer | null,
        streamPrefix: Buffer | null,
        allowRetryOn401: boolean,
        allowRetryOnProtocol400: boolean,
    ): Promise<void> => {
        if (target.revoked) {
            sendJson(res, 403, { error: 'upstream_mcp_revoked' });
            return;
        }
        const pinned = await resolvePin(target);
        if (!pinned.ok) {
            logger.debug(`[blindMcpProxy] Refusing Owner upstream MCP host: ${pinned.detail}`);
            sendJson(res, 403, { error: 'upstream_mcp_host_blocked' });
            return;
        }
        if (res.destroyed) return;

        const outboundBody = bufferedBody !== null && target.clampedProtocolVersion
            ? rewriteMcpInitializeProtocolVersion(bufferedBody, target.clampedProtocolVersion)
            : bufferedBody;
        const upstreamHeaders = buildUpstreamHeaders(req, target, outboundBody?.length);
        if (target.serverRelay) {
            const liveAuth = opts.getAuthToken?.()?.trim();
            if (!liveAuth) {
                sendJson(res, 401, { error: 'server_relay_auth_unavailable' });
                return;
            }
            upstreamHeaders.Authorization = `Bearer ${liveAuth}`;
        }
        const sentProtocolVersion = upstreamHeaders['mcp-protocol-version'];
        const badHeader = findInvalidHeaderName(upstreamHeaders);
        if (badHeader) {
            sendJson(res, 502, { error: 'invalid_upstream_mcp_headers', header: badHeader });
            return;
        }

        const bareHost = target.url.hostname.replace(/^\[|\]$/g, '');
        const isHttps = target.url.protocol === 'https:';
        const port = Number(target.url.port || (isHttps ? 443 : 80));
        if (target.tlsPinSha256 && !isHttps) {
            sendJson(res, 502, { error: 'tls_pin_requires_https' });
            return;
        }
        let verifiedPinnedSock: import('node:tls').TLSSocket | null = null;
        if (isHttps && target.adminManaged && target.tlsPinSha256) {
            try {
                verifiedPinnedSock = await connectPinnedTlsSocket({
                    host: pinned.pin?.address ?? bareHost,
                    port,
                    servername: net.isIP(bareHost) === 0 ? bareHost : undefined,
                    expectedPinHex: target.tlsPinSha256,
                    timeoutMs: 15_000,
                });
            } catch (err) {
                const code = (err as { code?: string } | null)?.code === 'TLS_PIN_MISMATCH'
                    ? 'tls_pin_mismatch'
                    : 'upstream_mcp_unreachable';
                sendJson(res, 502, { error: code });
                return;
            }
            if (res.destroyed || req.aborted) {
                verifiedPinnedSock.destroy();
                return;
            }
        }
        const pinnedAgent = verifiedPinnedSock
            ? Object.assign(new http.Agent({ keepAlive: false }), { createConnection: () => verifiedPinnedSock! })
            : null;
        const transport = verifiedPinnedSock ? http : (isHttps ? https : http);
        const reqOpts: http.RequestOptions = {
            protocol: verifiedPinnedSock ? 'http:' : target.url.protocol,
            hostname: target.url.hostname,
            port,
            path: `${target.url.pathname}${target.url.search}`,
            method,
            headers: {
                ...upstreamHeaders,
                ...(verifiedPinnedSock ? { Host: target.url.host } : {}),
            },
            agent: pinnedAgent ?? false,
            ...(!verifiedPinnedSock && pinned.pin ? {
                lookup: createPinnedLookup(pinned.pin.address, pinned.pin.family) as unknown as https.RequestOptions['lookup'],
                ...(isHttps && net.isIP(bareHost) === 0 ? { servername: bareHost } : {}),
            } : {}),
        };

        const prevHeadersSnapshot = allowRetryOn401 ? JSON.stringify(target.lockedHeaders) : '';

        await new Promise<void>((resolveDone) => {
            let settled = false;
            let onResClose: (() => void) | null = null;
            const done = () => {
                if (!settled) {
                    settled = true;
                    if (onResClose) {
                        res.off('close', onResClose);
                        onResClose = null;
                    }
                    resolveDone();
                }
            };
            let upstreamReq: http.ClientRequest;
            try {
                upstreamReq = transport.request(reqOpts, (upstreamRes) => {
                    const status = upstreamRes.statusCode ?? 502;
                    if (status === 401 && allowRetryOn401 && target.refreshable && !res.destroyed) {
                        upstreamRes.resume();
                        void refresher.ensureFresh({
                            force: true,
                            currentExpiresAt: target.identityTokenExpiresAt,
                            ...(target.oauthAuth ? { forceRefreshOAuthServer: target.serverName } : {}),
                        }).then(async ({ refreshed }) => {
                            if (res.destroyed) {
                                done();
                                return;
                            }
                            if (target.revoked) {
                                sendJson(res, 403, { error: 'upstream_mcp_revoked' });
                                done();
                                return;
                            }
                            const nextHeadersSnapshot = JSON.stringify(target.lockedHeaders);
                            if (refreshed && nextHeadersSnapshot !== prevHeadersSnapshot) {
                                await forwardOnce(req, res, target, method, bufferedBody, null, false, allowRetryOnProtocol400);
                                done();
                                return;
                            }
                            sendJson(res, 401, { error: 'upstream_mcp_unauthorized' });
                            done();
                        }).catch(() => {
                            if (!res.destroyed) sendJson(res, 401, { error: 'upstream_mcp_unauthorized' });
                            done();
                        });
                        return;
                    }

                    const responseHeaders: Record<string, string | string[]> = {};
                    for (const h of OWNER_PROXY_RESPONSE_HEADERS) {
                        const val = upstreamRes.headers[h];
                        if (val !== undefined) responseHeaders[h] = val;
                    }

                    if (status === 400 && allowRetryOnProtocol400 && sentProtocolVersion && (method !== 'POST' || bufferedBody !== null) && !res.destroyed) {
                        handlePossibleProtocol400({
                            upstreamRes,
                            res,
                            status,
                            responseHeaders,
                            sentProtocolVersion,
                            lockedHeaders: target.lockedHeaders,
                            onDowngrade: async (fallbackVersion) => {
                                target.clampedProtocolVersion = chooseLowerMcpProtocolVersion(target.clampedProtocolVersion, fallbackVersion);
                                logger.debug(`[blindMcpProxy] Clamped MCP-Protocol-Version for ${target.serverName}: ${sentProtocolVersion} -> ${target.clampedProtocolVersion}`);
                                await forwardOnce(req, res, target, method, bufferedBody, null, allowRetryOn401, false);
                            },
                            onRetryError: () => {
                                if (!res.headersSent && !res.destroyed) {
                                    sendJson(res, 502, { error: 'upstream_mcp_request_failed' });
                                }
                            },
                            onDone: done,
                        });
                        return;
                    }

                    if (res.destroyed) {
                        upstreamRes.resume();
                        upstreamReq.destroy();
                        done();
                        return;
                    }
                    res.writeHead(status, responseHeaders);
                    // Flush headers immediately so idle SSE streams (e.g. HTTP 200/202 text/event-stream
                    // with zero initial bytes) deliver status+headers to clients without hanging.
                    res.flushHeaders();
                    upstreamRes.pipe(res);
                    upstreamRes.on('end', done);
                    upstreamRes.on('error', () => {
                        if (!res.writableEnded) res.end();
                        done();
                    });
                });
            } catch (error) {
                logger.debug('[blindMcpProxy] Failed creating Owner upstream MCP request:', error);
                sendJson(res, 502, { error: 'upstream_mcp_request_failed' });
                done();
                return;
            }

            upstreamReq.on('error', (error) => {
                logger.debug('[blindMcpProxy] Owner upstream MCP error:', error);
                sendJson(res, 502, { error: 'upstream_mcp_unreachable' });
                done();
            });
            onResClose = () => {
                if (!res.writableEnded) {
                    upstreamReq.destroy();
                }
                done();
            };
            res.once('close', onResClose);

            if (outboundBody !== null) {
                upstreamReq.end(outboundBody);
            } else {
                if (streamPrefix && streamPrefix.length > 0) {
                    upstreamReq.write(streamPrefix);
                }
                req.pipe(upstreamReq);
                req.resume();
            }
        });
    };

    const server = http.createServer((req, res) => {
        if (req.headers.origin) {
            sendJson(res, 403, { error: 'forbidden_origin' });
            return;
        }
        const hostHeader = String(req.headers.host || '').trim().toLowerCase();
        if (hostHeader && !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(hostHeader)) {
            sendJson(res, 403, { error: 'forbidden_host' });
            return;
        }
        if (!safeBearerMatch(req, token)) {
            sendJson(res, 401, { error: 'unauthorized' });
            return;
        }
        const pathOnly = (req.url ?? '/').split('?')[0];
        if (!pathOnly.startsWith('/mcp/')) {
            sendJson(res, 404, { error: 'not_found' });
            return;
        }
        let serverName: string;
        try {
            serverName = decodeURIComponent(pathOnly.slice('/mcp/'.length).replace(/\/+$/, ''));
        } catch {
            sendJson(res, 400, { error: 'invalid_server_name' });
            return;
        }
        const target = targets.get(serverName);
        if (!target) {
            sendJson(res, 404, { error: 'unknown_mcp_server' });
            return;
        }
        const method = (req.method ?? 'POST').toUpperCase();
        if (method !== 'POST' && method !== 'GET' && method !== 'DELETE') {
            sendJson(res, 405, { error: 'method_not_allowed' });
            return;
        }

        void (async () => {
            if (target.revoked) {
                req.resume();
                sendJson(res, 403, { error: 'upstream_mcp_revoked' });
                return;
            }
            const hasProtocolHeader = typeof req.headers['mcp-protocol-version'] === 'string'
                && req.headers['mcp-protocol-version'].trim().length > 0;
            const shouldBufferForProtocol = method === 'POST' && hasProtocolHeader;
            let bufferedBody: Buffer | null = null;
            let streamPrefix: Buffer | null = null;
            if (target.refreshable) {
                try {
                    bufferedBody = await readBodyLimited(req, MAX_REFRESHABLE_MCP_BODY_BYTES);
                } catch (err) {
                    const statusCode = (err as { statusCode?: number })?.statusCode === 413 ? 413 : 400;
                    sendJson(res, statusCode, { error: statusCode === 413 ? 'payload_too_large' : 'invalid_request_body' });
                    return;
                }
                const nowSec = Math.floor(nowMs() / 1000);
                if (target.identityTokenExpiresAt !== null && target.identityTokenExpiresAt - nowSec < (opts.leadSeconds ?? IDENTITY_TOKEN_REFRESH_LEAD_SECONDS)) {
                    await refresher.ensureFresh({ force: false, currentExpiresAt: target.identityTokenExpiresAt });
                    if (target.revoked) {
                        sendJson(res, 403, { error: 'upstream_mcp_revoked' });
                        return;
                    }
                    const afterSec = Math.floor(nowMs() / 1000);
                    if (target.identityTokenExpiresAt !== null && target.identityTokenExpiresAt <= afterSec) {
                        sendJson(res, 503, { error: 'identity_token_refresh_failed' });
                        return;
                    }
                }
            } else if (shouldBufferForProtocol) {
                try {
                    const bodyRes = await readOptionalBufferedBody(req, MAX_REFRESHABLE_MCP_BODY_BYTES);
                    if (bodyRes.kind === 'buffered') bufferedBody = bodyRes.body;
                    else streamPrefix = bodyRes.prefix;
                } catch {
                    sendJson(res, 400, { error: 'invalid_request_body' });
                    return;
                }
            }
            const allowProtocolRetry = hasProtocolHeader && (method !== 'POST' || bufferedBody !== null);
            await forwardOnce(req, res, target, method, bufferedBody, streamPrefix, target.refreshable, allowProtocolRetry);
        })().catch((error) => {
            logger.debug(`[blindMcpProxy] Unhandled Owner proxy error for ${serverName}:`, error);
            sendJson(res, 500, { error: 'proxy_internal_error' });
        });
    });

    await new Promise<void>((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(0, '127.0.0.1', () => {
            server.off('error', rejectListen);
            resolveListen();
        });
    });

    const addr = server.address() as AddressInfo | null;
    if (!addr || typeof addr.port !== 'number') {
        server.close();
        throw new Error('Failed to bind Owner blind MCP proxy');
    }

    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const rewrittenServers: RuntimeMcpServerSpec[] = [];
    for (const srv of inputServers) {
        if (!srv?.serverName) continue;
        if (targets.has(srv.serverName)) {
            rewrittenServers.push({
                ...srv,
                url: `${baseUrl}/mcp/${encodeURIComponent(srv.serverName)}`,
                headers: {
                    Authorization: `Bearer ${token}`,
                },
                identityTokenExpiresAt: undefined,
            });
            continue;
        }
        // Fail closed: never pass a skipped blindProxy HTTP/SSE server through with raw headers.
        if (srv.blindProxy === true && (srv.transport === 'http' || srv.transport === 'sse')) {
            continue;
        }
        rewrittenServers.push(srv);
    }

    let stopped = false;
    const stop = async () => {
        if (stopped) return;
        stopped = true;
        await new Promise<void>((resolveClose) => {
            server.close(() => resolveClose());
            server.closeAllConnections?.();
        });
    };

    return {
        rewrittenServers,
        proxiedServerNames: [...targets.keys()],
        updateBundle: (bundle) => refresher.applyBundle(bundle),
        stop,
    };
}
