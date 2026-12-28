import { createHmac } from 'node:crypto';

export type MarketplaceIdentityRole = 'admin' | 'executive' | 'co_admin' | 'member';

export interface MarketplaceRuntimeIdentity {
    accountId: string;
    username?: string | null;
    displayName?: string | null;
    role?: MarketplaceIdentityRole;
    corpId?: string | null;
    unionId?: string | null;
    dingtalkUserId?: string | null;
    dingtalkOffboarded?: boolean;
    /** Unix timestamp in seconds when the directory membership status was last verified. */
    dingtalkCheckedAt?: number | null;
    /** Raw directory department IDs from the upstream identity provider (never manual compute-pool overrides). */
    deptIds?: ReadonlyArray<number | string> | null;
    primaryDeptId?: number | string | null;
    topDeptId?: number | string | null;
    topDeptName?: string | null;
    deptPath?: string | null;
    deptAncestorIds?: ReadonlyArray<number | string> | null;
    /** Read-only informational flag indicating whether this account has a separate compute-pool department override. */
    deptOverridden?: boolean;
}

export interface SignedMarketplaceIdentityToken {
    token: string;
    iat: number;
    exp: number;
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

function toPositiveDeptId(raw: unknown): number | null {
    if (typeof raw === 'number') {
        return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
    }
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!/^[1-9]\d{0,15}$/.test(trimmed)) return null;
        const parsed = Number(trimmed);
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    }
    return null;
}

function toPositiveDeptIdList(raw: unknown): number[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<number>();
    const out: number[] = [];
    for (const item of raw) {
        const id = toPositiveDeptId(item);
        if (id !== null && !seen.has(id)) {
            seen.add(id);
            out.push(id);
        }
    }
    return out;
}

function normalizeUnixSeconds(raw: unknown): number | null {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
    return Math.floor(raw);
}

/**
 * Resolves the HMAC-SHA256 signing secret for a specific team MCP gateway (`serverName`).
 *
 * Precedence:
 * 1. `LMC_MCP_IDENTITY_SECRETS_JSON`: JSON object mapping `<serverName>` to its dedicated
 *    per-gateway secret. If configured and malformed, fails closed (`""`) so a broken JSON
 *    override can never silently sign with a shared fallback secret. If `<serverName>` exists
 *    as an own key in the map, ONLY that value is used (even if empty/short).
 * 2. Fallback to `LMC_MCP_IDENTITY_SECRET` when no per-server key is present.
 */
export function readMcpIdentitySecret(serverName?: string): string {
    const rawMap = (process.env.LMC_MCP_IDENTITY_SECRETS_JSON ?? '').trim();
    if (rawMap) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(rawMap);
        } catch {
            return '';
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return '';
        }
        const key = serverName?.trim();
        if (key && Object.hasOwn(parsed, key)) {
            const val = (parsed as Record<string, unknown>)[key];
            return typeof val === 'string' ? val.trim() : '';
        }
    }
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
export function signMarketplaceIdentityTokenWithExpiry(
    identity: MarketplaceRuntimeIdentity,
    secret: string,
    opts: { audience: string; nowSeconds?: number; ttlSeconds?: number; requireDirectoryBinding?: boolean },
): SignedMarketplaceIdentityToken | null {
    const trimmedSecret = secret.trim();
    const sub = identity.accountId.trim();
    const aud = opts.audience.trim();
    if (trimmedSecret.length < MIN_SECRET_LENGTH || !sub || !aud) return null;
    // Fail closed when the caller's directory binding is already flagged offboarded.
    if (identity.dingtalkOffboarded === true) return null;

    const corpId = identity.corpId?.trim() || null;
    const unionId = identity.unionId?.trim() || null;
    const dingtalkUserId = identity.dingtalkUserId?.trim() || null;
    if (opts.requireDirectoryBinding === true && (!corpId || !unionId || !dingtalkUserId)) {
        return null;
    }

    const now = Math.floor(opts.nowSeconds ?? Date.now() / 1000);
    const ttl = Math.max(
        MIN_TTL_SECONDS,
        Math.min(MAX_TTL_SECONDS, Math.floor(opts.ttlSeconds ?? DEFAULT_TTL_SECONDS)),
    );
    const exp = now + ttl;

    const username = identity.username?.trim() || null;
    const displayName = identity.displayName?.trim() || username;
    const role: MarketplaceIdentityRole =
        identity.role === 'admin' || identity.role === 'executive' || identity.role === 'co_admin' || identity.role === 'member'
            ? identity.role
            : 'member';
    const payload = {
        v: 1,
        aud,
        sub,
        username,
        displayName,
        role,
        corpId,
        unionId,
        dingtalkUserId,
        dingtalkOffboarded: false,
        dingtalkCheckedAt: normalizeUnixSeconds(identity.dingtalkCheckedAt),
        deptIds: toPositiveDeptIdList(identity.deptIds),
        primaryDeptId: toPositiveDeptId(identity.primaryDeptId),
        topDeptId: toPositiveDeptId(identity.topDeptId),
        topDeptName: identity.topDeptName?.trim() || null,
        deptPath: identity.deptPath?.trim() || null,
        deptAncestorIds: toPositiveDeptIdList(identity.deptAncestorIds),
        deptOverridden: identity.deptOverridden === true,
        iat: now,
        exp,
    };

    const payloadB64 = base64UrlEncode(JSON.stringify(payload));
    const signingInput = `${IDENTITY_TOKEN_PREFIX}.${payloadB64}`;
    const sigB64 = base64UrlEncode(createHmac('sha256', trimmedSecret).update(signingInput, 'ascii').digest());
    return {
        token: `${signingInput}.${sigB64}`,
        iat: now,
        exp,
    };
}

export function signMarketplaceIdentityToken(
    identity: MarketplaceRuntimeIdentity,
    secret: string,
    opts: { audience: string; nowSeconds?: number; ttlSeconds?: number; requireDirectoryBinding?: boolean },
): string | null {
    return signMarketplaceIdentityTokenWithExpiry(identity, secret, opts)?.token ?? null;
}
