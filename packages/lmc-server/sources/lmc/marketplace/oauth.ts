import { createHash, randomBytes } from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { AccessError } from '../access/policy';
import {
    executePinnedHttpRequest,
    isBlockedHostnameLiteral,
    isProbeAddressAllowed,
    type PinnedProbeHttpRequest,
    type PinnedProbeHttpResponse,
    type ProbeDeps,
} from './probe';

export type OAuthTokenEndpointAuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic';
export type OAuthDeliveryMode = 'web_callback' | 'manual_loopback';

/**
 * Dedicated RFC 8252 loopback redirect URI used strictly as an automatic fallback when a
 * remote OAuth provider restricts DCR `redirect_uris` to a loopback/IDE host whitelist
 * (e.g. rejecting self-hosted HTTPS web origins with `400 invalid_redirect_uri`).
 * Uses a high unassigned port on 127.0.0.1 so local dev servers never receive or strip `?code=`.
 */
export const LOOPBACK_OAUTH_REDIRECT_URI = 'http://127.0.0.1:41939/yulor/oauth/callback';

export interface ParsedWwwAuthenticateBearer {
    scheme: 'bearer';
    realm?: string;
    resourceMetadataUrl?: string;
    scope?: string;
    error?: string;
    errorDescription?: string;
}

export interface DiscoveredMcpOAuthMetadata {
    resourceUrl: string;
    resource: string;
    issuer: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    registrationEndpoint?: string;
    tokenEndpointAuthMethodsSupported: string[];
    scopesSupported: string[];
    supportsDcr: boolean;
}

export interface RegisteredOAuthClient {
    clientId: string;
    clientSecret?: string;
    tokenEndpointAuthMethod: OAuthTokenEndpointAuthMethod;
    dynamicallyRegistered: boolean;
}

export interface OAuthTokenResponse {
    accessToken: string;
    refreshToken?: string;
    tokenType: string;
    expiresAt: number | null;
    scopes?: string[];
}

export interface OAuthRefreshOutcome {
    ok: boolean;
    permanentFailure?: boolean;
    errorCode?: string;
    errorMessage?: string;
    token?: OAuthTokenResponse;
}

export interface PendingOAuthTransaction {
    state: string;
    accountId: string;
    itemId: string;
    deliveryMode: OAuthDeliveryMode;
    isAdminControlled: boolean;
    /** Trust boundary for authorization server endpoints (discovery/DCR/token exchange); never elevated by member-supplied body overrides. */
    allowPrivateAuthEndpoints: boolean;
    resourceUrl: string;
    resource: string;
    issuer: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    registrationEndpoint?: string;
    tokenEndpointAuthMethod: OAuthTokenEndpointAuthMethod;
    clientId: string;
    clientSecret?: string;
    dynamicallyRegistered: boolean;
    scopes: string[];
    redirectUri: string;
    codeVerifier: string;
    /** Full upstream IdP authorize URL built when the transaction was created. */
    upstreamAuthorizeUrl: string;
    /** True when started by a non-web token (device/session) and awaiting authenticated browser handoff to bind `lmc_mcp_oauth_bind`. */
    requiresHandoff?: boolean;
    /** SHA-256 hex digest of the HttpOnly SameSite=Lax binding cookie verified unconditionally at callback. */
    browserBindHash?: string;
    createdAt: number;
    expiresAt: number;
}

export interface OAuthHttpDeps extends ProbeDeps {
    discoveryTimeoutMs?: number;
    tokenTimeoutMs?: number;
}

const MAX_OAUTH_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_DISCOVERY_TIMEOUT_MS = 6_000;
const DEFAULT_TOKEN_TIMEOUT_MS = 10_000;
const PENDING_TX_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_TXS = 512;
const MAX_PENDING_TXS_PER_ACCOUNT = 16;
const SAFE_HTTP_TOKEN_VALUE_RE = /^[\x21-\x7E]{1,16384}$/;
const PERMANENT_OAUTH_ERROR_CODES = new Set([
    'invalid_grant',
    'invalid_client',
    'unauthorized_client',
    'access_denied',
    'invalid_token',
]);

export function canonicalizeMcpResourceUrl(rawUrl: string): string {
    const parsed = new URL(rawUrl.trim());
    parsed.hash = '';
    return parsed.toString();
}

function normalizeIssuer(raw: string): string {
    return raw.trim().replace(/\/+$/, '');
}

/**
 * Parses `WWW-Authenticate` header(s) for a `Bearer` challenge and extracts standard
 * RFC 6750 / RFC 9728 parameters (`resource_metadata`, `scope`, `realm`, `error`).
 */
export function parseWwwAuthenticateBearer(rawHeader: string | undefined): ParsedWwwAuthenticateBearer | null {
    if (!rawHeader || typeof rawHeader !== 'string') return null;
    const match = /\bBearer\b([^]*)$/i.exec(rawHeader);
    if (!match) return null;
    const tail = match[1].trim();
    const out: ParsedWwwAuthenticateBearer = { scheme: 'bearer' };
    if (!tail) return out;

    const paramRe = /([a-zA-Z0-9_-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^\s,]+))/g;
    let m: RegExpExecArray | null;
    while ((m = paramRe.exec(tail)) !== null) {
        const key = m[1].toLowerCase();
        const rawVal = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : (m[3] ?? '');
        const val = rawVal.trim();
        if (!val) continue;
        if (key === 'realm' && !out.realm) out.realm = val;
        else if (key === 'resource_metadata' && !out.resourceMetadataUrl) out.resourceMetadataUrl = val;
        else if (key === 'scope' && !out.scope) out.scope = val;
        else if (key === 'error' && !out.error) out.error = val;
        else if (key === 'error_description' && !out.errorDescription) out.errorDescription = val;
    }
    return out;
}

function isIpv4Rfc1918(ip: string): boolean {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    const [a, b] = parts;
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * Resolves and SSRF-validates an OAuth endpoint URL with single-lookup DNS pinning.
 * Enforces `https:` for all public URLs; permits `http:` ONLY when `isAdminControlled`
 * is true AND every resolved IP is strictly RFC1918 private LAN.
 */
export async function resolveAndPinSafeOAuthUrl(
    rawUrl: string,
    isAdminControlled: boolean,
    deps: OAuthHttpDeps = {},
    label = 'OAuth URL',
): Promise<{ url: URL; pinnedAddress: string; pinnedFamily: 4 | 6 }> {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        throw new AccessError(400, 'oauth_invalid_url', `${label} 格式无效`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new AccessError(400, 'oauth_invalid_url', `${label} 仅支持 HTTPS 协议`);
    }
    if (parsed.username || parsed.password) {
        throw new AccessError(400, 'oauth_invalid_url', `${label} 不能包含内嵌账号密码`);
    }
    if (parsed.protocol === 'http:' && !isAdminControlled) {
        throw new AccessError(400, 'oauth_https_required', `${label} 必须使用 HTTPS 加密连接`);
    }

    const rawHost = parsed.hostname.replace(/^\[|\]$/g, '');
    if (isBlockedHostnameLiteral(rawHost)) {
        throw new AccessError(400, 'oauth_url_blocked', `${label} 指向本机或受限主机名，已被安全策略拒绝`);
    }

    const ipVersion = net.isIP(rawHost);
    if (ipVersion === 4 || ipVersion === 6) {
        if (!isProbeAddressAllowed(rawHost, isAdminControlled)) {
            throw new AccessError(400, 'oauth_url_blocked', `${label} 指向受限网段，已被安全策略拒绝`);
        }
        if (parsed.protocol === 'http:' && !isIpv4Rfc1918(rawHost)) {
            throw new AccessError(400, 'oauth_https_required', `${label} 在公网环境下必须使用 HTTPS`);
        }
        return { url: parsed, pinnedAddress: rawHost, pinnedFamily: ipVersion };
    }

    const lookupImpl = deps.lookupImpl ?? (async (hostname: string) => dns.lookup(hostname, { all: true }));
    let resolvedAddrs: Array<{ address: string; family?: number }>;
    try {
        resolvedAddrs = await lookupImpl(rawHost);
    } catch {
        throw new AccessError(502, 'oauth_dns_failed', `${label} 域名解析失败`);
    }
    if (!Array.isArray(resolvedAddrs) || resolvedAddrs.length === 0) {
        throw new AccessError(502, 'oauth_dns_failed', `${label} 域名解析为空`);
    }
    if (resolvedAddrs.some((entry) => !isProbeAddressAllowed(entry.address, isAdminControlled))) {
        throw new AccessError(400, 'oauth_url_blocked', `${label} 解析到受限或私有地址，已被安全策略拒绝`);
    }
    if (parsed.protocol === 'http:' && resolvedAddrs.some((entry) => !isIpv4Rfc1918(entry.address.trim()))) {
        throw new AccessError(400, 'oauth_https_required', `${label} 在公网环境下必须使用 HTTPS`);
    }

    const pinnedAddress = resolvedAddrs[0].address.trim();
    const detected = net.isIP(pinnedAddress);
    return {
        url: parsed,
        pinnedAddress,
        pinnedFamily: detected === 6 ? 6 : 4,
    };
}

async function pinnedOAuthRequest(
    rawUrl: string,
    isAdminControlled: boolean,
    opts: {
        method: 'GET' | 'POST';
        headers?: Record<string, string>;
        body?: string;
        timeoutMs: number;
    },
    deps: OAuthHttpDeps = {},
    label = 'OAuth endpoint',
): Promise<PinnedProbeHttpResponse> {
    const pinned = await resolveAndPinSafeOAuthUrl(rawUrl, isAdminControlled, deps, label);
    const requestImpl = deps.requestImpl ?? executePinnedHttpRequest;
    const req: PinnedProbeHttpRequest = {
        url: pinned.url,
        pinnedAddress: pinned.pinnedAddress,
        pinnedFamily: pinned.pinnedFamily,
        method: opts.method,
        headers: {
            Accept: 'application/json',
            'User-Agent': 'Yulor-MCP-OAuth/1.0',
            ...(opts.headers ?? {}),
        },
        ...(opts.body !== undefined ? { body: opts.body } : {}),
        timeoutMs: opts.timeoutMs,
        maxBytes: MAX_OAUTH_RESPONSE_BYTES,
        readBody: true,
    };
    const res = await requestImpl(req);
    if (res.status >= 300 && res.status < 400) {
        throw new AccessError(502, 'oauth_redirect_blocked', `${label} 返回了未允许的 HTTP 重定向`);
    }
    return res;
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
        return null;
    } catch {
        return null;
    }
}

function readStringArray(raw: unknown, maxItems = 32): string[] {
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item === 'string' && item.trim()) {
            out.push(item.trim().slice(0, 128));
            if (out.length >= maxItems) break;
        }
    }
    return out;
}

interface DiscoveredPrm {
    resource: string;
    authorizationServers: string[];
    scopesSupported: string[];
}

async function fetchPrmCandidate(
    candidateUrl: string,
    mcpOrigin: string,
    isAdminControlled: boolean,
    deps: OAuthHttpDeps,
): Promise<DiscoveredPrm | null> {
    try {
        const res = await pinnedOAuthRequest(
            candidateUrl,
            isAdminControlled,
            { method: 'GET', timeoutMs: deps.discoveryTimeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS },
            deps,
            'Protected Resource Metadata',
        );
        if (res.status < 200 || res.status >= 300) return null;
        const json = tryParseJsonObject(res.body);
        if (!json) return null;
        const authServers = readStringArray(json.authorization_servers, 8);
        if (authServers.length === 0) return null;
        let resource = typeof json.resource === 'string' && json.resource.trim()
            ? json.resource.trim()
            : '';
        if (resource) {
            try {
                const parsedRes = new URL(resource);
                // Guard against cross-origin resource spoofing.
                if (parsedRes.origin !== mcpOrigin) return null;
                parsedRes.hash = '';
                resource = parsedRes.toString();
            } catch {
                return null;
            }
        }
        return {
            resource,
            authorizationServers: authServers,
            scopesSupported: readStringArray(json.scopes_supported, 32),
        };
    } catch {
        return null;
    }
}

async function fetchAuthorizationServerMetadata(
    issuerUrlRaw: string,
    isAdminControlled: boolean,
    deps: OAuthHttpDeps,
): Promise<{
    issuer: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    registrationEndpoint?: string;
    tokenEndpointAuthMethodsSupported: string[];
    scopesSupported: string[];
} | null> {
    let parsedIssuer: URL;
    try {
        parsedIssuer = new URL(issuerUrlRaw.trim());
    } catch {
        return null;
    }
    const cleanPath = parsedIssuer.pathname.replace(/\/+$/, '');
    const candidates = cleanPath && cleanPath !== '/'
        ? [
            `${parsedIssuer.origin}/.well-known/oauth-authorization-server${cleanPath}`,
            `${parsedIssuer.origin}/.well-known/openid-configuration${cleanPath}`,
            `${parsedIssuer.origin}${cleanPath}/.well-known/openid-configuration`,
        ]
        : [
            `${parsedIssuer.origin}/.well-known/oauth-authorization-server`,
            `${parsedIssuer.origin}/.well-known/openid-configuration`,
        ];

    const expectedIssuer = normalizeIssuer(issuerUrlRaw);
    for (const candidate of candidates) {
        try {
            const res = await pinnedOAuthRequest(
                candidate,
                isAdminControlled,
                { method: 'GET', timeoutMs: deps.discoveryTimeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS },
                deps,
                'Authorization Server Metadata',
            );
            if (res.status < 200 || res.status >= 300) continue;
            const json = tryParseJsonObject(res.body);
            if (!json) continue;
            const authEp = typeof json.authorization_endpoint === 'string' ? json.authorization_endpoint.trim() : '';
            const tokenEp = typeof json.token_endpoint === 'string' ? json.token_endpoint.trim() : '';
            if (!authEp || !tokenEp) continue;

            // Validate exact issuer match (RFC 8414 §3.3) when advertised.
            const declaredIssuer = typeof json.issuer === 'string' && json.issuer.trim()
                ? normalizeIssuer(json.issuer)
                : expectedIssuer;
            if (declaredIssuer !== expectedIssuer) {
                continue;
            }

            // Require S256 PKCE when the server publishes code_challenge_methods_supported.
            const challengeMethods = readStringArray(json.code_challenge_methods_supported, 16);
            if (challengeMethods.length > 0 && !challengeMethods.includes('S256')) {
                continue;
            }

            // SSRF-validate authorization_endpoint, token_endpoint, and optional registration_endpoint upfront.
            await resolveAndPinSafeOAuthUrl(authEp, isAdminControlled, deps, 'authorization_endpoint');
            await resolveAndPinSafeOAuthUrl(tokenEp, isAdminControlled, deps, 'token_endpoint');
            let regEp: string | undefined;
            if (typeof json.registration_endpoint === 'string' && json.registration_endpoint.trim()) {
                const candidateReg = json.registration_endpoint.trim();
                await resolveAndPinSafeOAuthUrl(candidateReg, isAdminControlled, deps, 'registration_endpoint');
                regEp = candidateReg;
            }

            return {
                issuer: declaredIssuer,
                authorizationEndpoint: authEp,
                tokenEndpoint: tokenEp,
                ...(regEp ? { registrationEndpoint: regEp } : {}),
                tokenEndpointAuthMethodsSupported: readStringArray(json.token_endpoint_auth_methods_supported, 16),
                scopesSupported: readStringArray(json.scopes_supported, 32),
            };
        } catch {
            // Try next candidate
        }
    }
    return null;
}

/**
 * Discovers MCP OAuth 2.1 metadata following RFC 9728 (Protected Resource Metadata)
 * and RFC 8414 (Authorization Server Metadata), with automatic fallback to an
 * unauthenticated MCP `WWW-Authenticate` challenge and origin AS metadata.
 */
export async function discoverMcpOAuthMetadata(opts: {
    mcpUrl: string;
    isAdminControlled: boolean;
    /** Optional separate trust flag for authorization-server endpoints (defaults to `isAdminControlled`). */
    allowPrivateAuthEndpoints?: boolean;
    explicitAuthorizationServer?: string;
    wwwAuthenticateHeader?: string;
    allowProbeChallenge?: boolean;
}, deps: OAuthHttpDeps = {}): Promise<DiscoveredMcpOAuthMetadata | null> {
    const resourceUrl = canonicalizeMcpResourceUrl(opts.mcpUrl);
    const parsedMcp = new URL(resourceUrl);
    const allowPrivateAs = opts.allowPrivateAuthEndpoints ?? opts.isAdminControlled;
    await resolveAndPinSafeOAuthUrl(resourceUrl, opts.isAdminControlled, deps, 'MCP 服务地址');

    let prm: DiscoveredPrm | null = null;
    const challenge = parseWwwAuthenticateBearer(opts.wwwAuthenticateHeader);

    if (!opts.explicitAuthorizationServer?.trim()) {
        const prmCandidates: string[] = [];
        if (challenge?.resourceMetadataUrl) {
            prmCandidates.push(challenge.resourceMetadataUrl);
        }
        const cleanPath = parsedMcp.pathname && parsedMcp.pathname !== '/' ? parsedMcp.pathname : '';
        if (cleanPath) {
            prmCandidates.push(`${parsedMcp.origin}/.well-known/oauth-protected-resource${cleanPath}`);
        }
        prmCandidates.push(`${parsedMcp.origin}/.well-known/oauth-protected-resource`);

        const seen = new Set<string>();
        for (const cand of prmCandidates) {
            if (seen.has(cand)) continue;
            seen.add(cand);
            prm = await fetchPrmCandidate(cand, parsedMcp.origin, opts.isAdminControlled, deps);
            if (prm) break;
        }

        // If well-known PRM wasn't found directly and we don't already have a challenge header,
        // send one lightweight unauthenticated MCP initialize request to check for `WWW-Authenticate`.
        if (!prm && !opts.wwwAuthenticateHeader && opts.allowProbeChallenge !== false) {
            try {
                const probeRes = await pinnedOAuthRequest(
                    resourceUrl,
                    opts.isAdminControlled,
                    {
                        method: 'POST',
                        headers: {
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
                                clientInfo: { name: 'yulor-oauth-discovery', version: '1.0.0' },
                            },
                        }),
                        timeoutMs: Math.min(deps.discoveryTimeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS, 4_500),
                    },
                    deps,
                    'MCP OAuth challenge',
                );
                if (probeRes.status === 401) {
                    const fromProbe = parseWwwAuthenticateBearer(probeRes.headers['www-authenticate']);
                    if (fromProbe?.resourceMetadataUrl && !seen.has(fromProbe.resourceMetadataUrl)) {
                        prm = await fetchPrmCandidate(fromProbe.resourceMetadataUrl, parsedMcp.origin, opts.isAdminControlled, deps);
                    }
                }
            } catch {
                // Fall through to origin AS metadata fallback
            }
        }
    }

    const issuerCandidates: string[] = [];
    if (opts.explicitAuthorizationServer?.trim()) {
        issuerCandidates.push(opts.explicitAuthorizationServer.trim());
    }
    if (prm) {
        issuerCandidates.push(...prm.authorizationServers);
    }
    if (issuerCandidates.length === 0) {
        issuerCandidates.push(parsedMcp.origin);
    }

    for (const issuerCandidate of issuerCandidates) {
        const asMeta = await fetchAuthorizationServerMetadata(issuerCandidate, allowPrivateAs, deps);
        if (!asMeta) continue;
        const challengeScopes = challenge?.scope ? challenge.scope.split(/\s+/).filter(Boolean) : [];
        const scopesSupported = prm?.scopesSupported.length
            ? prm.scopesSupported
            : (asMeta.scopesSupported.length ? asMeta.scopesSupported : challengeScopes);
        return {
            resourceUrl,
            resource: prm?.resource || resourceUrl,
            issuer: asMeta.issuer,
            authorizationEndpoint: asMeta.authorizationEndpoint,
            tokenEndpoint: asMeta.tokenEndpoint,
            ...(asMeta.registrationEndpoint ? { registrationEndpoint: asMeta.registrationEndpoint } : {}),
            tokenEndpointAuthMethodsSupported: asMeta.tokenEndpointAuthMethodsSupported,
            scopesSupported,
            supportsDcr: Boolean(asMeta.registrationEndpoint),
        };
    }

    return null;
}

function chooseRegistrationAuthMethod(supported: readonly string[]): OAuthTokenEndpointAuthMethod {
    if (supported.includes('none')) return 'none';
    if (supported.includes('client_secret_post') || supported.length === 0) return 'client_secret_post';
    if (supported.includes('client_secret_basic')) return 'client_secret_basic';
    return 'client_secret_post';
}

function sanitizeOAuthDisplayText(raw: unknown, maxLen: number): string {
    if (typeof raw !== 'string') return '';
    return raw
        .replace(/[\u0000-\u001F\u007F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

function isRedirectUriDcrRejection(status: number, errorCode: string, errorDescription: string): boolean {
    if (status !== 400) return false;
    if (errorCode === 'invalid_redirect_uri') return true;
    const desc = errorDescription.toLowerCase();
    if (errorCode === 'invalid_client_metadata') {
        return /redirect_uri|whitelist|allowlist|localhost|127\.0\.0\.1|loopback|callback|host|domain/.test(desc);
    }
    return !errorCode
        && desc.includes('redirect_uri')
        && /whitelist|allowlist|localhost|127\.0\.0\.1|loopback|not allowed|invalid|unsupported/.test(desc);
}

export function parseManualOAuthCallbackUrl(
    rawUrl: string,
    expectedRedirectUri: string,
): { state: string; code: string; error: string; iss: string } {
    let parsed: URL;
    let expected: URL;
    try {
        parsed = new URL(rawUrl.trim());
        expected = new URL(expectedRedirectUri);
    } catch {
        throw new AccessError(400, 'oauth_invalid_callback_url', '回调链接格式无效，请完整复制浏览器地址栏中的跳转地址');
    }
    if (parsed.origin !== expected.origin || parsed.pathname !== expected.pathname) {
        throw new AccessError(400, 'oauth_invalid_callback_url', '回调链接与本次授权的回环地址不匹配，请确认复制了跳转后的完整地址');
    }
    return {
        state: parsed.searchParams.get('state')?.trim() ?? '',
        code: parsed.searchParams.get('code')?.trim() ?? '',
        error: parsed.searchParams.get('error')?.trim() ?? '',
        iss: parsed.searchParams.get('iss')?.trim() ?? '',
    };
}

export async function registerOAuthClient(opts: {
    registrationEndpoint: string;
    redirectUri: string;
    tokenEndpointAuthMethodsSupported: readonly string[];
    isAdminControlled: boolean;
}, deps: OAuthHttpDeps = {}): Promise<RegisteredOAuthClient> {
    const preferredMethod = chooseRegistrationAuthMethod(opts.tokenEndpointAuthMethodsSupported);
    const res = await pinnedOAuthRequest(
        opts.registrationEndpoint,
        opts.isAdminControlled,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                client_name: 'Yulor',
                redirect_uris: [opts.redirectUri],
                grant_types: ['authorization_code', 'refresh_token'],
                response_types: ['code'],
                token_endpoint_auth_method: preferredMethod,
            }),
            timeoutMs: deps.discoveryTimeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS,
        },
        deps,
        'OAuth Dynamic Client Registration',
    );
    if (res.status < 200 || res.status >= 300) {
        const errObj = tryParseJsonObject(res.body);
        const rawCode = typeof errObj?.error === 'string' ? errObj.error.trim().toLowerCase() : '';
        const safeCode = rawCode.replace(/[^a-z0-9._-]/g, '').slice(0, 64);
        const safeDesc = sanitizeOAuthDisplayText(errObj?.error_description, 160);
        const redirectUriRejected = isRedirectUriDcrRejection(res.status, safeCode, safeDesc);
        const detailPart = safeCode
            ? (safeDesc ? `${safeCode}: ${safeDesc}` : safeCode)
            : safeDesc;
        let regHost = '';
        let regPath = '';
        try {
            const parsedReg = new URL(opts.registrationEndpoint);
            regHost = parsedReg.hostname.toLowerCase();
            regPath = parsedReg.pathname.toLowerCase();
        } catch {
            regHost = '';
            regPath = '';
        }
        const looksLikeClientAllowlist = res.status === 403 && !redirectUriRejected && (
            (regHost === 'api.figma.com' && regPath === '/v1/oauth/mcp/register')
            || /(?:client\s+(?:allowlist|whitelist)|(?:allowlist|whitelist)(?:ed)?\s+clients?|unapproved\s+client|approved\s+clients?\s+only|client\s+(?:is\s+)?not\s+(?:in\s+)?(?:the\s+)?(?:allowlist|whitelist|approved))/i.test(`${safeCode} ${safeDesc}`)
        );
        const allowlistHint = looksLikeClientAllowlist && !detailPart
            ? '动态客户端注册被目标服务拒绝 (HTTP 403)：该官方 MCP（如 Figma mcp.figma.com）仅向白名单客户端开放动态 OAuth 注册，请改用团队中转服务或填写自有 OAuth Client ID/Secret'
            : (res.status === 403 && !detailPart
                ? '动态客户端注册被目标服务拒绝 (HTTP 403)：远端服务拒绝了动态 OAuth 客户端注册（可能受客户端白名单或访问策略限制），请改用团队中转服务或填写自有 OAuth Client ID/Secret'
                : (detailPart
                    ? `动态客户端注册失败 (HTTP ${res.status} · ${detailPart})`
                    : `动态客户端注册失败 (HTTP ${res.status})`));
        throw new AccessError(
            502,
            'oauth_dcr_failed',
            allowlistHint,
            {
                upstreamStatus: res.status,
                ...(safeCode ? { upstreamError: safeCode } : {}),
                ...(safeDesc ? { upstreamDescription: safeDesc } : {}),
                ...(redirectUriRejected ? { redirectUriRejected: true } : {}),
                ...(looksLikeClientAllowlist ? { clientAllowlistRejected: true } : {}),
            },
        );
    }
    const json = tryParseJsonObject(res.body);
    const clientId = typeof json?.client_id === 'string' ? json.client_id.trim() : '';
    if (!clientId || clientId.length > 512) {
        throw new AccessError(502, 'oauth_dcr_failed', '动态客户端注册未返回有效的 client_id');
    }
    const clientSecret = typeof json?.client_secret === 'string' && json.client_secret.trim().length > 0
        ? json.client_secret.trim().slice(0, 2048)
        : undefined;
    const echoedMethod = typeof json?.token_endpoint_auth_method === 'string'
        ? json.token_endpoint_auth_method.trim()
        : '';
    let tokenEndpointAuthMethod: OAuthTokenEndpointAuthMethod =
        echoedMethod === 'none' || echoedMethod === 'client_secret_post' || echoedMethod === 'client_secret_basic'
            ? echoedMethod
            : preferredMethod;
    if (clientSecret && tokenEndpointAuthMethod === 'none') {
        tokenEndpointAuthMethod = opts.tokenEndpointAuthMethodsSupported.includes('client_secret_basic')
            && !opts.tokenEndpointAuthMethodsSupported.includes('client_secret_post')
            ? 'client_secret_basic'
            : 'client_secret_post';
    }
    return {
        clientId,
        ...(clientSecret ? { clientSecret } : {}),
        tokenEndpointAuthMethod,
        dynamicallyRegistered: true,
    };
}

function buildTokenEndpointAuth(
    params: URLSearchParams,
    headers: Record<string, string>,
    clientId: string,
    clientSecret: string | undefined,
    method: OAuthTokenEndpointAuthMethod,
): void {
    if (method === 'client_secret_basic' && clientSecret) {
        const encoded = Buffer.from(
            `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`,
            'utf8',
        ).toString('base64');
        headers.Authorization = `Basic ${encoded}`;
        return;
    }
    params.set('client_id', clientId);
    if (method === 'client_secret_post' && clientSecret) {
        params.set('client_secret', clientSecret);
    }
}

function parseOAuthTokenPayload(rawBody: string, nowMs: number): OAuthTokenResponse | null {
    const json = tryParseJsonObject(rawBody);
    if (!json) return null;
    const accessToken = typeof json.access_token === 'string' ? json.access_token.trim() : '';
    if (!accessToken || !SAFE_HTTP_TOKEN_VALUE_RE.test(accessToken)) return null;
    const refreshToken = typeof json.refresh_token === 'string' && json.refresh_token.trim().length > 0
        ? json.refresh_token.trim().slice(0, 16384)
        : undefined;
    const tokenTypeRaw = typeof json.token_type === 'string' && json.token_type.trim()
        ? json.token_type.trim()
        : 'Bearer';
    const tokenType = tokenTypeRaw.toLowerCase() === 'bearer' ? 'Bearer' : tokenTypeRaw.slice(0, 32);
    const expiresInNum = typeof json.expires_in === 'number'
        ? json.expires_in
        : (typeof json.expires_in === 'string' ? Number(json.expires_in) : NaN);
    const expiresAt = Number.isFinite(expiresInNum) && expiresInNum > 0
        ? Math.floor(nowMs / 1000) + Math.floor(expiresInNum)
        : null;
    const scopes = typeof json.scope === 'string' && json.scope.trim()
        ? json.scope.trim().split(/\s+/).filter(Boolean).slice(0, 32)
        : undefined;
    return {
        accessToken,
        ...(refreshToken ? { refreshToken } : {}),
        tokenType,
        expiresAt,
        ...(scopes ? { scopes } : {}),
    };
}

export async function exchangeOAuthAuthorizationCode(opts: {
    tx: PendingOAuthTransaction;
    code: string;
}, deps: OAuthHttpDeps = {}): Promise<OAuthTokenResponse> {
    const nowMs = (deps.now ?? (() => Date.now()))();
    const params = new URLSearchParams();
    params.set('grant_type', 'authorization_code');
    params.set('code', opts.code);
    params.set('redirect_uri', opts.tx.redirectUri);
    params.set('code_verifier', opts.tx.codeVerifier);
    params.set('resource', opts.tx.resource);

    const headers: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
    };
    buildTokenEndpointAuth(
        params,
        headers,
        opts.tx.clientId,
        opts.tx.clientSecret,
        opts.tx.tokenEndpointAuthMethod,
    );

    const res = await pinnedOAuthRequest(
        opts.tx.tokenEndpoint,
        opts.tx.allowPrivateAuthEndpoints,
        {
            method: 'POST',
            headers,
            body: params.toString(),
            timeoutMs: deps.tokenTimeoutMs ?? DEFAULT_TOKEN_TIMEOUT_MS,
        },
        deps,
        'OAuth token_endpoint',
    );
    if (res.status < 200 || res.status >= 300) {
        const errObj = tryParseJsonObject(res.body);
        const code = typeof errObj?.error === 'string' ? errObj.error.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) : `http_${res.status}`;
        throw new AccessError(502, 'oauth_token_exchange_failed', `授权令牌换取失败 (${code})`);
    }
    const token = parseOAuthTokenPayload(res.body, nowMs);
    if (!token) {
        throw new AccessError(502, 'oauth_token_exchange_failed', '授权服务器未返回有效的 access_token');
    }
    return token;
}

export async function refreshOAuthAccessToken(opts: {
    tokenEndpoint: string;
    resource: string;
    clientId: string;
    clientSecret?: string;
    tokenEndpointAuthMethod: OAuthTokenEndpointAuthMethod;
    refreshToken: string;
    scopes?: readonly string[];
    isAdminControlled: boolean;
}, deps: OAuthHttpDeps = {}): Promise<OAuthRefreshOutcome> {
    const nowMs = (deps.now ?? (() => Date.now()))();
    const params = new URLSearchParams();
    params.set('grant_type', 'refresh_token');
    params.set('refresh_token', opts.refreshToken);
    if (opts.resource) params.set('resource', opts.resource);
    if (opts.scopes && opts.scopes.length > 0) params.set('scope', opts.scopes.join(' '));

    const headers: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
    };
    buildTokenEndpointAuth(
        params,
        headers,
        opts.clientId,
        opts.clientSecret,
        opts.tokenEndpointAuthMethod,
    );

    try {
        const res = await pinnedOAuthRequest(
            opts.tokenEndpoint,
            opts.isAdminControlled,
            {
                method: 'POST',
                headers,
                body: params.toString(),
                timeoutMs: deps.tokenTimeoutMs ?? DEFAULT_TOKEN_TIMEOUT_MS,
            },
            deps,
            'OAuth token_endpoint',
        );
        if (res.status < 200 || res.status >= 300) {
            const errObj = tryParseJsonObject(res.body);
            const rawCode = typeof errObj?.error === 'string' ? errObj.error.trim().toLowerCase() : '';
            const safeCode = rawCode.replace(/[^a-z0-9._-]/g, '').slice(0, 64) || `http_${res.status}`;
            const permanentFailure = (res.status === 400 || res.status === 401)
                && (PERMANENT_OAUTH_ERROR_CODES.has(safeCode) || res.status === 401);
            return {
                ok: false,
                permanentFailure,
                errorCode: safeCode,
                errorMessage: permanentFailure
                    ? '授权已失效或已被撤销，请重新点击「OAuth 授权」'
                    : `令牌自动续签暂时失败 (${safeCode})`,
            };
        }
        const token = parseOAuthTokenPayload(res.body, nowMs);
        if (!token) {
            return {
                ok: false,
                permanentFailure: false,
                errorCode: 'invalid_token_response',
                errorMessage: '授权服务器刷新响应缺少有效 access_token',
            };
        }
        return { ok: true, token };
    } catch (err) {
        return {
            ok: false,
            permanentFailure: false,
            errorCode: err instanceof AccessError ? err.code : 'refresh_network_error',
            errorMessage: '无法连接授权服务器自动续签，将稍后重试',
        };
    }
}

export class MarketplaceOAuthTransactionStore {
    private readonly pending = new Map<string, PendingOAuthTransaction>();

    create(
        input: Omit<PendingOAuthTransaction, 'state' | 'codeVerifier' | 'upstreamAuthorizeUrl' | 'createdAt' | 'expiresAt' | 'deliveryMode'> & {
            deliveryMode?: OAuthDeliveryMode;
        },
        nowMs = Date.now(),
    ): {
        tx: PendingOAuthTransaction;
        authorizeUrl: string;
    } {
        this.prune(nowMs);
        // Per-account cap prevents one caller from evicting other accounts' pending transactions.
        const acctStates: string[] = [];
        for (const [k, existing] of this.pending.entries()) {
            if (existing.accountId === input.accountId) acctStates.push(k);
        }
        while (acctStates.length >= MAX_PENDING_TXS_PER_ACCOUNT) {
            const drop = acctStates.shift();
            if (drop) this.pending.delete(drop);
        }
        if (this.pending.size >= MAX_PENDING_TXS) {
            const oldestKey = this.pending.keys().next().value;
            if (oldestKey) this.pending.delete(oldestKey);
        }
        const state = randomBytes(32).toString('base64url');
        const codeVerifier = randomBytes(32).toString('base64url');
        const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

        const authUrl = new URL(input.authorizationEndpoint);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('client_id', input.clientId);
        authUrl.searchParams.set('redirect_uri', input.redirectUri);
        authUrl.searchParams.set('state', state);
        authUrl.searchParams.set('code_challenge', codeChallenge);
        authUrl.searchParams.set('code_challenge_method', 'S256');
        authUrl.searchParams.set('resource', input.resource);
        if (input.scopes.length > 0) {
            authUrl.searchParams.set('scope', input.scopes.join(' '));
        }
        const upstreamAuthorizeUrl = authUrl.toString();

        const tx: PendingOAuthTransaction = {
            ...input,
            deliveryMode: input.deliveryMode ?? 'web_callback',
            state,
            codeVerifier,
            upstreamAuthorizeUrl,
            createdAt: nowMs,
            expiresAt: nowMs + PENDING_TX_TTL_MS,
        };
        this.pending.set(state, tx);

        return { tx, authorizeUrl: upstreamAuthorizeUrl };
    }

    peek(state: string, nowMs = Date.now()): PendingOAuthTransaction | null {
        const clean = state.trim();
        if (!clean || clean.length > 256) return null;
        const tx = this.pending.get(clean);
        if (!tx) return null;
        if (tx.expiresAt <= nowMs) {
            this.pending.delete(clean);
            return null;
        }
        return tx;
    }

    /** Atomically marks a non-web handoff transaction as browser-bound so the callback can proceed once. */
    completeHandoff(state: string, browserBindHash: string, nowMs = Date.now()): PendingOAuthTransaction | null {
        const tx = this.peek(state, nowMs);
        if (!tx || !tx.requiresHandoff || tx.browserBindHash) return null;
        tx.requiresHandoff = false;
        tx.browserBindHash = browserBindHash;
        return tx;
    }

    consume(state: string, nowMs = Date.now()): PendingOAuthTransaction | null {
        const clean = state.trim();
        if (!clean || clean.length > 256) return null;
        const tx = this.pending.get(clean);
        if (!tx) return null;
        // Single-use: always delete immediately before any async token exchange.
        this.pending.delete(clean);
        if (tx.expiresAt <= nowMs) return null;
        return tx;
    }

    /** Consumes only a standard browser-callback transaction without disturbing manual-loopback states. */
    consumeWebCallback(state: string, nowMs = Date.now()): PendingOAuthTransaction | null {
        const tx = this.peek(state, nowMs);
        if (!tx || tx.deliveryMode !== 'web_callback') return null;
        this.pending.delete(tx.state);
        return tx;
    }

    /** Consumes only a manual-loopback transaction owned by `accountId` for `itemId`. */
    consumeManualLoopback(state: string, accountId: string, itemId: string, nowMs = Date.now()): PendingOAuthTransaction | null {
        const tx = this.peek(state, nowMs);
        if (!tx || tx.deliveryMode !== 'manual_loopback' || tx.accountId !== accountId || tx.itemId !== itemId) {
            return null;
        }
        this.pending.delete(tx.state);
        return tx;
    }

    prune(nowMs = Date.now()): void {
        for (const [k, tx] of this.pending.entries()) {
            if (tx.expiresAt <= nowMs) this.pending.delete(k);
        }
    }

    clear(): void {
        this.pending.clear();
    }
}

export function renderOAuthHandoffConfirmHtml(opts: {
    confirmPath: string;
    issuer: string;
}): { html: string; cspHeader: string } {
    const nonce = randomBytes(16).toString('base64');
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>确认 OAuth 2.0 授权 · Yulor</title>
<style nonce="${nonce}">
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f8fafc;color:#0f172a}
@media(prefers-color-scheme:dark){body{background:#0f172a;color:#f8fafc}.card{background:#1e293b;border-color:#334155}.msg{color:#cbd5e1}.btn{background:#2563eb;color:#fff}}
.card{width:100%;max-width:440px;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px 24px;text-align:center;box-shadow:0 12px 32px rgba(15,23,42,.08)}
h1{margin:0 0 10px;font-size:18px;line-height:1.4}
.msg{margin:0 0 20px;font-size:14px;line-height:1.6;color:#475569;word-break:break-word}
.btn{display:inline-block;text-decoration:none;border-radius:10px;padding:11px 20px;font-size:14px;font-weight:600;background:#0f172a;color:#fff}
</style>
</head>
<body>
<div class="card">
  <h1>确认本人账号并前往授权</h1>
  <p class="msg">为防止跨账号授权劫持，请确认当前浏览器已登录发起本次授权的 Yulor 账号，随后将跳转到授权服务（${escapeHtml(opts.issuer)}）。</p>
  <a class="btn" href="${escapeHtml(opts.confirmPath)}">确认并继续授权</a>
</div>
</body>
</html>`;
    const cspHeader = `default-src 'none'; style-src 'nonce-${nonce}'; frame-ancestors 'none'`;
    return { html, cspHeader };
}

export const marketplaceOAuthTransactions = new MarketplaceOAuthTransactionStore();

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function safeJsonInline(value: unknown): string {
    return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export function renderOAuthCallbackHtml(opts: {
    ok: boolean;
    itemId?: string;
    title: string;
    message: string;
    errorCode?: string;
    targetOrigin: string;
}): { html: string; cspHeader: string } {
    const nonce = randomBytes(16).toString('base64');
    const payload = {
        type: 'yulor_mcp_oauth_complete',
        ok: opts.ok,
        ...(opts.itemId ? { itemId: opts.itemId } : {}),
        ...(opts.errorCode ? { errorCode: opts.errorCode } : {}),
    };
    const accent = opts.ok ? '#16a34a' : '#dc2626';
    const icon = opts.ok ? '✓' : '!';
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(opts.title)} · Yulor</title>
<style nonce="${nonce}">
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f8fafc;color:#0f172a}
@media(prefers-color-scheme:dark){body{background:#0f172a;color:#f8fafc}.card{background:#1e293b;border-color:#334155}.msg{color:#cbd5e1}.btn{background:#334155;color:#f8fafc}}
.card{width:100%;max-width:420px;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px 24px;text-align:center;box-shadow:0 12px 32px rgba(15,23,42,.08)}
.badge{width:48px;height:48px;border-radius:999px;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:700;color:#fff;background:${accent}}
h1{margin:0 0 8px;font-size:18px;line-height:1.4}
.msg{margin:0 0 20px;font-size:14px;line-height:1.6;color:#475569;word-break:break-word}
.btn{appearance:none;border:0;border-radius:10px;padding:10px 18px;font-size:14px;font-weight:600;cursor:pointer;background:#0f172a;color:#fff}
</style>
</head>
<body>
<div class="card">
  <div class="badge" aria-hidden="true">${icon}</div>
  <h1>${escapeHtml(opts.title)}</h1>
  <p class="msg">${escapeHtml(opts.message)}</p>
  <button class="btn" id="close-btn" type="button">关闭窗口</button>
</div>
<script nonce="${nonce}">
(function(){
  try {
    if (window.opener && typeof window.opener.postMessage === 'function') {
      window.opener.postMessage(${safeJsonInline(payload)}, ${safeJsonInline(opts.targetOrigin)});
    }
  } catch (e) {}
  var btn = document.getElementById('close-btn');
  if (btn) btn.addEventListener('click', function(){ window.close(); });
  ${opts.ok ? 'setTimeout(function(){ try { window.close(); } catch (e) {} }, 1100);' : ''}
})();
</script>
</body>
</html>`;
    const cspHeader = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'`;
    return { html, cspHeader };
}
