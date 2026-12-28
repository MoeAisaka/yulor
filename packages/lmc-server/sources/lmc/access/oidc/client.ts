import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { executePinnedHttpRequest, type PinnedProbeHttpRequest, type PinnedProbeHttpResponse } from '../../marketplace/probe';
import { isAllowedOidcUrl, isBlockedOidcMetadataIp, type OidcCredentials } from './config';
import { verifyOidcIdToken, type JwkEntry, type VerifiedIdToken, OidcTokenError } from './jwks';

export type FetchLike = (url: string, init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    redirect?: 'manual' | 'error' | 'follow';
    signal?: AbortSignal;
}) => Promise<{
    ok: boolean;
    status: number;
    text(): Promise<string>;
}>;

export type OidcDiscoveryDoc = {
    issuer: string;
    authorization_endpoint: string;
    token_endpoint: string;
    jwks_uri: string;
    userinfo_endpoint?: string;
    end_session_endpoint?: string;
};

export type OidcResolvedEndpoints = {
    issuer: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    jwksUri: string;
    userinfoEndpoint: string | null;
    endSessionEndpoint: string | null;
};

export type OidcUserInfo = {
    preferredUsername: string | null;
    displayName: string | null;
    dingtalkUserId: string | null;
    dingtalkUnionId: string | null;
};

export type OidcExchangeResult = {
    verified: VerifiedIdToken;
    idToken: string;
    accessToken: string;
};

export type OidcDiscoveryTestResult = {
    issuer: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    jwksUri: string;
    userinfoEndpoint: string | null;
    endSessionEndpoint: string | null;
    keyCount: number;
};

export interface OidcClient {
    buildAuthorizeUrl(input: {
        redirectUri: string;
        state: string;
        oidcNonce: string;
        codeChallenge: string;
    }): Promise<string>;
    exchangeCode(input: {
        code: string;
        redirectUri: string;
        codeVerifier: string;
        expectedNonce: string;
    }): Promise<OidcExchangeResult>;
    fetchUserInfo(input: {
        accessToken: string;
        expectedSub: string;
        claims: {
            usernameClaim: string;
            displayNameClaim: string;
            dingtalkUserIdClaim: string | null;
            dingtalkUnionIdClaim: string | null;
        };
    }): Promise<OidcUserInfo>;
    buildLogoutUrl(input: {
        idTokenHint: string;
        postLogoutRedirectUri: string | null;
    }): Promise<string | null>;
    testDiscovery(): Promise<OidcDiscoveryTestResult>;
}

export class OidcUpstreamError extends Error {
    constructor(readonly code: string, message?: string) {
        super(message ?? code);
    }
}

const HTTP_TIMEOUT_MS = 10_000;
const DISCOVERY_TTL_MS = 10 * 60_000;
const JWKS_TTL_MS = 10 * 60_000;
const JWKS_FORCE_REFRESH_COOLDOWN_MS = 15_000;
const MAX_JSON_BYTES = 256 * 1024;
const MAX_JWKS_BYTES = 512 * 1024;

export function pkceChallengeS256(codeVerifier: string): string {
    return createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

function discoveryUrlForIssuer(issuer: string): string {
    const trimmed = issuer.endsWith('/') ? issuer.slice(0, -1) : issuer;
    return `${trimmed}/.well-known/openid-configuration`;
}

function pickString(obj: Record<string, unknown>, keys: Array<string | null | undefined>, maxLen = 128): string | null {
    for (const key of keys) {
        if (!key) continue;
        const value = obj[key];
        if (typeof value === 'string') {
            const trimmed = value.trim();
            if (trimmed.length > 0) return trimmed.slice(0, maxLen);
        }
    }
    return null;
}

export function createOidcClient(deps: {
    credentials: OidcCredentials;
    fetch: FetchLike;
    now?: () => number;
    resolveHost?: (hostname: string) => Promise<Array<{ address: string }>>;
    pinnedRequest?: (req: PinnedProbeHttpRequest) => Promise<PinnedProbeHttpResponse>;
}): OidcClient {
    const now = deps.now ?? Date.now;
    const { credentials } = deps;
    const isRealGlobalFetch = deps.fetch === (globalThis.fetch as unknown as FetchLike);

    let cachedDiscovery: { doc: OidcDiscoveryDoc; expiresAt: number } | null = null;
    let cachedJwks: { keys: JwkEntry[]; expiresAt: number; lastForcedRefreshAt: number } | null = null;

    async function resolveWithTimeout(
        resolver: (hostname: string) => Promise<Array<{ address: string }>>,
        hostname: string,
        timeoutMs: number,
    ): Promise<Array<{ address: string }>> {
        const clamped = Math.max(1, timeoutMs);
        return await new Promise<Array<{ address: string }>>((resolve, reject) => {
            let settled = false;
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                reject(new OidcUpstreamError('network_error'));
            }, clamped);
            resolver(hostname).then(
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

    async function fetchJson(url: string, init: {
        method?: string;
        headers?: Record<string, string>;
        body?: string;
        maxBytes?: number;
    }): Promise<Record<string, unknown>> {
        if (!isAllowedOidcUrl(url)) throw new OidcUpstreamError('disallowed_url');
        const deadline = Date.now() + HTTP_TIMEOUT_MS;
        const maxBytes = init.maxBytes ?? MAX_JSON_BYTES;
        const parsedUrl = new URL(url);
        const host = parsedUrl.hostname.toLowerCase().replace(/^\[|\]$/g, '');
        const shouldCheckDns = Boolean(deps.resolveHost || deps.pinnedRequest || isRealGlobalFetch);
        const pinnedTargets: Array<{ address: string; family: 4 | 6 }> = [];

        if (shouldCheckDns) {
            const ipVer = isIP(host);
            if (ipVer === 4 || ipVer === 6) {
                if (isBlockedOidcMetadataIp(host)) throw new OidcUpstreamError('disallowed_url');
                pinnedTargets.push({ address: host, family: ipVer });
            } else {
                const resolver = deps.resolveHost ?? ((h: string) => lookup(h, { all: true }));
                const remainingForDns = deadline - Date.now();
                if (remainingForDns <= 0) throw new OidcUpstreamError('network_error');
                let records: Array<{ address: string }>;
                try {
                    records = await resolveWithTimeout(resolver, host, remainingForDns);
                } catch (error) {
                    if (error instanceof OidcUpstreamError) throw error;
                    throw new OidcUpstreamError('network_error');
                }
                if (!Array.isArray(records) || records.length === 0) {
                    throw new OidcUpstreamError('network_error');
                }
                const seen = new Set<string>();
                for (const rec of records) {
                    if (isBlockedOidcMetadataIp(rec.address)) {
                        throw new OidcUpstreamError('disallowed_url');
                    }
                    const cleanAddr = rec.address.trim().replace(/^\[|\]$/g, '');
                    const detected = isIP(cleanAddr);
                    if ((detected === 4 || detected === 6) && !seen.has(cleanAddr) && pinnedTargets.length < 6) {
                        seen.add(cleanAddr);
                        pinnedTargets.push({ address: cleanAddr, family: detected });
                    }
                }
                if (pinnedTargets.length === 0) {
                    throw new OidcUpstreamError('network_error');
                }
            }
        }

        const usePinnedTransport = Boolean(pinnedTargets.length > 0 && (deps.pinnedRequest || isRealGlobalFetch));
        if (usePinnedTransport) {
            const reqImpl = deps.pinnedRequest ?? executePinnedHttpRequest;
            const method = (init.method ?? 'GET').toUpperCase() as 'GET' | 'POST';
            const PRE_CONNECT_RETRY_CODES = new Set([
                'ECONNREFUSED',
                'EHOSTUNREACH',
                'ENETUNREACH',
                'EADDRNOTAVAIL',
                'EAI_AGAIN',
            ]);
            const canRetryOnNextTarget = (error: unknown): boolean => {
                // Idempotent GET requests (discovery, JWKS, userinfo) can safely fall back across validated IPs.
                if (method === 'GET') return true;
                // Non-idempotent POST requests (RFC 6749 §4.1.2 one-time code exchange) may ONLY fall back
                // when the transport failed strictly before establishing a TCP connection (zero bytes sent).
                const code = typeof (error as { code?: unknown } | null)?.code === 'string'
                    ? String((error as { code: string }).code).toUpperCase()
                    : '';
                if (PRE_CONNECT_RETRY_CODES.has(code)) return true;
                return error instanceof Error
                    && /\b(?:ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EADDRNOTAVAIL|EAI_AGAIN)\b/.test(error.message);
            };
            let response: PinnedProbeHttpResponse | null = null;
            for (let i = 0; i < pinnedTargets.length; i += 1) {
                const target = pinnedTargets[i];
                const remaining = deadline - Date.now();
                if (remaining <= 0) {
                    throw new OidcUpstreamError('network_error');
                }
                const perAttemptTimeout = pinnedTargets.length - i > 1
                    ? Math.max(500, Math.floor(remaining / (pinnedTargets.length - i)))
                    : remaining;
                try {
                    response = await reqImpl({
                        url: parsedUrl,
                        pinnedAddress: target.address,
                        pinnedFamily: target.family,
                        method,
                        headers: init.headers ?? {},
                        ...(init.body !== undefined ? { body: init.body } : {}),
                        timeoutMs: Math.min(remaining, perAttemptTimeout),
                        maxBytes: maxBytes + 1,
                        readBody: true,
                    });
                    break;
                } catch (error) {
                    if (error instanceof OidcUpstreamError) throw error;
                    if (i === pinnedTargets.length - 1 || !canRetryOnNextTarget(error)) {
                        throw new OidcUpstreamError('network_error');
                    }
                }
            }
            if (!response) {
                throw new OidcUpstreamError('network_error');
            }
            if (response.status >= 300 && response.status < 400) {
                throw new OidcUpstreamError('unexpected_redirect');
            }
            if (response.status < 200 || response.status >= 300) {
                throw new OidcUpstreamError(`http_${response.status}`);
            }
            if (Buffer.byteLength(response.body, 'utf8') > maxBytes) {
                throw new OidcUpstreamError('response_too_large');
            }
            try {
                const parsed = JSON.parse(response.body);
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    throw new OidcUpstreamError('invalid_json');
                }
                return parsed as Record<string, unknown>;
            } catch (error) {
                if (error instanceof OidcUpstreamError) throw error;
                throw new OidcUpstreamError('invalid_json');
            }
        }

        const remainingForFetch = deadline - Date.now();
        if (remainingForFetch <= 0) throw new OidcUpstreamError('network_error');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), remainingForFetch);
        try {
            const response = await deps.fetch(url, {
                method: init.method ?? 'GET',
                headers: init.headers,
                body: init.body,
                redirect: 'manual',
                signal: controller.signal,
            });
            if (response.status >= 300 && response.status < 400) {
                throw new OidcUpstreamError('unexpected_redirect');
            }
            if (!response.ok) {
                throw new OidcUpstreamError(`http_${response.status}`);
            }
            const text = await response.text();
            if (Buffer.byteLength(text, 'utf8') > maxBytes) {
                throw new OidcUpstreamError('response_too_large');
            }
            const parsed = JSON.parse(text);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new OidcUpstreamError('invalid_json');
            }
            return parsed as Record<string, unknown>;
        } catch (error) {
            if (error instanceof OidcUpstreamError) throw error;
            throw new OidcUpstreamError('network_error');
        } finally {
            clearTimeout(timer);
        }
    }

    async function loadDiscovery(force = false): Promise<OidcDiscoveryDoc> {
        const at = now();
        if (!force && cachedDiscovery && cachedDiscovery.expiresAt > at) {
            return cachedDiscovery.doc;
        }
        const url = discoveryUrlForIssuer(credentials.issuer);
        const raw = await fetchJson(url, { headers: { Accept: 'application/json' } });
        if (raw.issuer !== credentials.issuer) {
            throw new OidcUpstreamError('discovery_issuer_mismatch');
        }
        const authorization_endpoint = typeof raw.authorization_endpoint === 'string' ? raw.authorization_endpoint : '';
        const token_endpoint = typeof raw.token_endpoint === 'string' ? raw.token_endpoint : '';
        const jwks_uri = typeof raw.jwks_uri === 'string' ? raw.jwks_uri : '';
        if (!isAllowedOidcUrl(authorization_endpoint) || !isAllowedOidcUrl(token_endpoint) || !isAllowedOidcUrl(jwks_uri)) {
            throw new OidcUpstreamError('discovery_invalid_endpoints');
        }
        const userinfo_endpoint = typeof raw.userinfo_endpoint === 'string' && isAllowedOidcUrl(raw.userinfo_endpoint)
            ? raw.userinfo_endpoint
            : undefined;
        const end_session_endpoint = typeof raw.end_session_endpoint === 'string' && isAllowedOidcUrl(raw.end_session_endpoint)
            ? raw.end_session_endpoint
            : undefined;
        const doc: OidcDiscoveryDoc = {
            issuer: credentials.issuer,
            authorization_endpoint,
            token_endpoint,
            jwks_uri,
            ...(userinfo_endpoint ? { userinfo_endpoint } : {}),
            ...(end_session_endpoint ? { end_session_endpoint } : {}),
        };
        cachedDiscovery = { doc, expiresAt: at + DISCOVERY_TTL_MS };
        return doc;
    }

    async function resolveEndpoints(forceDiscovery = false): Promise<OidcResolvedEndpoints> {
        const hasCoreManual = Boolean(
            credentials.authorizationEndpoint
            && credentials.tokenEndpoint
            && credentials.jwksUri,
        );
        let doc: OidcDiscoveryDoc | null = null;
        if (!hasCoreManual || forceDiscovery || !credentials.userinfoEndpoint || !credentials.endSessionEndpoint) {
            try {
                doc = await loadDiscovery(forceDiscovery);
            } catch (error) {
                if (!hasCoreManual || forceDiscovery) throw error;
            }
        }
        const authorizationEndpoint = credentials.authorizationEndpoint ?? doc?.authorization_endpoint ?? null;
        const tokenEndpoint = credentials.tokenEndpoint ?? doc?.token_endpoint ?? null;
        const jwksUri = credentials.jwksUri ?? doc?.jwks_uri ?? null;
        if (!authorizationEndpoint || !tokenEndpoint || !jwksUri) {
            throw new OidcUpstreamError('missing_endpoints');
        }
        return {
            issuer: credentials.issuer,
            authorizationEndpoint,
            tokenEndpoint,
            jwksUri,
            userinfoEndpoint: credentials.userinfoEndpoint ?? doc?.userinfo_endpoint ?? null,
            endSessionEndpoint: credentials.endSessionEndpoint ?? doc?.end_session_endpoint ?? null,
        };
    }

    async function getJwks(jwksUri: string, forceRefresh: boolean): Promise<JwkEntry[]> {
        const at = now();
        if (cachedJwks && !forceRefresh && cachedJwks.expiresAt > at) {
            return cachedJwks.keys;
        }
        if (forceRefresh && cachedJwks && at - cachedJwks.lastForcedRefreshAt < JWKS_FORCE_REFRESH_COOLDOWN_MS) {
            return cachedJwks.keys;
        }
        const raw = await fetchJson(jwksUri, { headers: { Accept: 'application/json' }, maxBytes: MAX_JWKS_BYTES });
        if (!Array.isArray(raw.keys)) throw new OidcUpstreamError('invalid_jwks');
        const keys = raw.keys.filter((k): k is JwkEntry => Boolean(k && typeof k === 'object' && !Array.isArray(k)));
        cachedJwks = {
            keys,
            expiresAt: at + JWKS_TTL_MS,
            lastForcedRefreshAt: forceRefresh ? at : (cachedJwks?.lastForcedRefreshAt ?? 0),
        };
        return keys;
    }

    async function buildAuthorizeUrl(input: {
        redirectUri: string;
        state: string;
        oidcNonce: string;
        codeChallenge: string;
    }): Promise<string> {
        const endpoints = await resolveEndpoints(false);
        const url = new URL(endpoints.authorizationEndpoint);
        url.searchParams.set('response_type', 'code');
        url.searchParams.set('client_id', credentials.clientId);
        url.searchParams.set('redirect_uri', input.redirectUri);
        url.searchParams.set('scope', credentials.scopes);
        url.searchParams.set('state', input.state);
        url.searchParams.set('nonce', input.oidcNonce);
        url.searchParams.set('code_challenge', input.codeChallenge);
        url.searchParams.set('code_challenge_method', 'S256');
        return url.toString();
    }

    async function exchangeCode(input: {
        code: string;
        redirectUri: string;
        codeVerifier: string;
        expectedNonce: string;
    }): Promise<OidcExchangeResult> {
        const endpoints = await resolveEndpoints(false);
        const params = new URLSearchParams();
        params.set('grant_type', 'authorization_code');
        params.set('code', input.code);
        params.set('redirect_uri', input.redirectUri);
        params.set('code_verifier', input.codeVerifier);

        const headers: Record<string, string> = {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
        };
        if (credentials.tokenAuthMethod === 'client_secret_basic') {
            const formEncode = (value: string) => encodeURIComponent(value).replace(/%20/g, '+');
            const basic = Buffer.from(
                `${formEncode(credentials.clientId)}:${formEncode(credentials.clientSecret)}`,
                'utf8',
            ).toString('base64');
            headers.Authorization = `Basic ${basic}`;
        } else {
            params.set('client_id', credentials.clientId);
            params.set('client_secret', credentials.clientSecret);
        }

        const tokenRes = await fetchJson(endpoints.tokenEndpoint, {
            method: 'POST',
            headers,
            body: params.toString(),
        });
        const idToken = typeof tokenRes.id_token === 'string' ? tokenRes.id_token : '';
        const accessToken = typeof tokenRes.access_token === 'string' ? tokenRes.access_token : '';
        if (!idToken || !accessToken) {
            throw new OidcTokenError('missing_tokens');
        }

        const verified = await verifyOidcIdToken({
            idToken,
            expectedIssuer: credentials.issuer,
            expectedAudience: credentials.clientId,
            expectedNonce: input.expectedNonce,
            nowSeconds: Math.floor(now() / 1000),
            getJwks: (forceRefresh) => getJwks(endpoints.jwksUri, forceRefresh),
        });

        return { verified, idToken, accessToken };
    }

    async function fetchUserInfo(input: {
        accessToken: string;
        expectedSub: string;
        claims: {
            usernameClaim: string;
            displayNameClaim: string;
            dingtalkUserIdClaim: string | null;
            dingtalkUnionIdClaim: string | null;
        };
    }): Promise<OidcUserInfo> {
        const endpoints = await resolveEndpoints(false);
        if (!endpoints.userinfoEndpoint) {
            return { preferredUsername: null, displayName: null, dingtalkUserId: null, dingtalkUnionId: null };
        }
        const raw = await fetchJson(endpoints.userinfoEndpoint, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${input.accessToken}`,
                Accept: 'application/json',
            },
        });
        // Support both flat OIDC userinfo payloads and wrapped `{ code, data: { ... } }` envelopes.
        let payload: Record<string, unknown> = raw;
        if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
            if (typeof raw.code === 'number' && raw.code !== 0 && raw.code !== 1 && raw.code !== 200) {
                throw new OidcUpstreamError('userinfo_error_code');
            }
            payload = raw.data as Record<string, unknown>;
        }
        if (typeof payload.sub === 'string' && payload.sub !== input.expectedSub) {
            throw new OidcTokenError('userinfo_subject_mismatch');
        }
        const preferredUsername = pickString(payload, [input.claims.usernameClaim, 'preferred_username', 'username']);
        const displayName = pickString(payload, [input.claims.displayNameClaim, 'name', 'real_name', 'nickname']);
        const dingtalkUserId = input.claims.dingtalkUserIdClaim
            ? pickString(payload, [input.claims.dingtalkUserIdClaim])
            : null;
        const dingtalkUnionId = input.claims.dingtalkUnionIdClaim
            ? pickString(payload, [input.claims.dingtalkUnionIdClaim])
            : null;
        return { preferredUsername, displayName, dingtalkUserId, dingtalkUnionId };
    }

    async function buildLogoutUrl(input: {
        idTokenHint: string;
        postLogoutRedirectUri: string | null;
    }): Promise<string | null> {
        const endpoints = await resolveEndpoints(false);
        if (!endpoints.endSessionEndpoint) return null;
        const url = new URL(endpoints.endSessionEndpoint);
        url.searchParams.set('id_token_hint', input.idTokenHint);
        const postLogout = input.postLogoutRedirectUri ?? credentials.postLogoutRedirectUri;
        if (postLogout && isAllowedOidcUrl(postLogout)) {
            url.searchParams.set('post_logout_redirect_uri', postLogout);
        }
        return url.toString();
    }

    async function testDiscovery(): Promise<OidcDiscoveryTestResult> {
        const endpoints = await resolveEndpoints(true);
        const keys = await getJwks(endpoints.jwksUri, true);
        return {
            issuer: endpoints.issuer,
            authorizationEndpoint: endpoints.authorizationEndpoint,
            tokenEndpoint: endpoints.tokenEndpoint,
            jwksUri: endpoints.jwksUri,
            userinfoEndpoint: endpoints.userinfoEndpoint,
            endSessionEndpoint: endpoints.endSessionEndpoint,
            keyCount: keys.length,
        };
    }

    return {
        buildAuthorizeUrl,
        exchangeCode,
        fetchUserInfo,
        buildLogoutUrl,
        testDiscovery,
    };
}
