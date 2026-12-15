import { createHmac } from 'node:crypto';

export interface MarketplaceRuntimeIdentity {
    accountId: string;
    username?: string | null;
    displayName?: string | null;
    dingtalkUserId?: string | null;
    dingtalkOffboarded?: boolean;
}

export const YULOR_IDENTITY_TOKEN_PLACEHOLDER = '${yulor:identityToken}';

const IDENTITY_TOKEN_PREFIX = 'yulor_id_v1';
const MIN_SECRET_LENGTH = 32;
const DEFAULT_TTL_SECONDS = 24 * 60 * 60; // 24h; downstream gateways also enforce live directory status
const MIN_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 7 * 24 * 60 * 60;

function base64UrlEncode(input: Buffer | string): string {
    const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
    return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function readMcpIdentitySecret(): string {
    return (process.env.LMC_MCP_IDENTITY_SECRET ?? '').trim();
}

export function buildMarketplaceIdentityAudience(urlOrigin: string, serverName: string): string {
    return `${urlOrigin.trim()}#${serverName.trim()}`;
}

/**
 * Signs a compact HMAC-SHA256 caller identity assertion (`yulor_id_v1.<payload>.<sig>`)
 * bound to a specific team MCP gateway audience (`aud = <origin>#<serverName>`) so
 * self-hosted internal MCP services can verify the authenticated Yulor caller without
 * distributing shared upstream tokens or allowing cross-gateway token replay.
 */
export function signMarketplaceIdentityToken(
    identity: MarketplaceRuntimeIdentity,
    secret: string,
    opts: { audience: string; nowSeconds?: number; ttlSeconds?: number },
): string | null {
    const trimmedSecret = secret.trim();
    const sub = identity.accountId.trim();
    const aud = opts.audience.trim();
    if (trimmedSecret.length < MIN_SECRET_LENGTH || !sub || !aud) return null;
    // Fail closed when the caller's directory binding is already flagged offboarded.
    if (identity.dingtalkOffboarded === true) return null;

    const now = Math.floor(opts.nowSeconds ?? Date.now() / 1000);
    const ttl = Math.max(
        MIN_TTL_SECONDS,
        Math.min(MAX_TTL_SECONDS, Math.floor(opts.ttlSeconds ?? DEFAULT_TTL_SECONDS)),
    );

    const username = identity.username?.trim() || null;
    const displayName = identity.displayName?.trim() || username;
    const dingtalkUserId = identity.dingtalkUserId?.trim() || null;
    const payload = {
        v: 1,
        aud,
        sub,
        username,
        displayName,
        dingtalkUserId,
        dingtalkOffboarded: false,
        iat: now,
        exp: now + ttl,
    };

    const payloadB64 = base64UrlEncode(JSON.stringify(payload));
    const signingInput = `${IDENTITY_TOKEN_PREFIX}.${payloadB64}`;
    const sigB64 = base64UrlEncode(createHmac('sha256', trimmedSecret).update(signingInput, 'ascii').digest());
    return `${signingInput}.${sigB64}`;
}
